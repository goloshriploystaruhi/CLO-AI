"""Project-local checkpoints for raw, fully drafted nodes. Whole-model QA is separate."""
import json
import os
import re
import stat
import tempfile
from pathlib import Path

from .components import fingerprint

_SIGNATURE = re.compile(r'[a-f0-9]{64}')
_FILE_BYTES = 2_000_000
_BUDGET = 64_000_000
_ENTRIES = 1024


def _plain_directory(path):
    info = path.lstat()
    return stat.S_ISDIR(info.st_mode) and not getattr(info, 'st_file_attributes', 0) & 0x400


class ComponentCache:
    def __init__(self, path):
        self.path = Path(path)
        if not self.path.is_absolute() or self.path.name != 'component-calculations':
            raise ValueError('Некорректный каталог расчёта узлов')
        self.hits = set()
        self.enabled = True

    def _file(self, signature):
        if not _SIGNATURE.fullmatch(signature):
            raise ValueError('Некорректный отпечаток узла')
        return self.path / (signature + '.json')

    def read(self, signature, roles):
        if not self.enabled:
            return None
        try:
            if not _plain_directory(self.path):
                return None
            file = self._file(signature)
            info = file.lstat()
            if not stat.S_ISREG(info.st_mode) or info.st_size > _FILE_BYTES:
                return None
            with file.open(encoding='ascii') as stream:
                payload = json.loads(stream.read(_FILE_BYTES + 1))
            pieces = payload['pieces']
            if (payload.get('version') != 1 or payload.get('signature') != signature or
                payload.get('digest') != fingerprint(pieces) or [p['role'] for p in pieces] != roles):
                return None
            self.hits.add(signature)
            return pieces
        except (OSError, ValueError, TypeError, KeyError, AttributeError, RecursionError):
            return None

    def write(self, signature, pieces):
        pieces = [{key:value for key,value in piece.items() if key not in ('id', 'notches', 'construction_version')}
                  for piece in pieces]
        payload = {'version':1, 'signature':signature, 'pieces':pieces, 'digest':fingerprint(pieces)}
        data = json.dumps(payload, ensure_ascii=True, allow_nan=False, separators=(',', ':')).encode('ascii')
        if len(data) > _FILE_BYTES:
            return
        staged = None
        try:
            self.path.mkdir(exist_ok=True)
            if not _plain_directory(self.path):
                return
            file = self._file(signature)
            usage = [entry.lstat().st_size for entry in self.path.iterdir()]
            if len(usage) >= _ENTRIES or sum(usage) + len(data) > _BUDGET:
                return
            with tempfile.NamedTemporaryFile(dir=self.path, prefix='.node-', suffix='.tmp', delete=False) as stream:
                staged = Path(stream.name)
                stream.write(data)
                stream.flush()
                os.fsync(stream.fileno())
            os.replace(staged, file)
        except OSError:
            pass
        finally:
            if staged is not None:
                try:
                    staged.unlink(missing_ok=True)
                except OSError:
                    pass
