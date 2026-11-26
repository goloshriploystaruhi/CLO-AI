"""Declared fabric measurements, separate from a virtual CLO assignment."""
import math


SCHEMA = {
    'fabric_index': 'optional existing nonnegative CLO fabric index',
    'properties': {
        'source': {'kind': 'measured|supplier|estimated', 'reference': 'sample/report or basis of estimate',
                   'method': 'optional protocol, load and conditioning when known'},
        'warp|weft|bias': {'stretch_percent': 'extension divided by original length × 100',
                           'recovery_percent': 'recovered extension divided by applied extension × 100',
                           'shrinkage_percent': 'length loss divided by original length × 100; negative means growth'},
        'thickness_mm': 'positive thickness in mm',
    },
    'formula_inputs': 'f_thickness_mm and f_<warp|weft|bias>_<property> in generic designs; absent properties have no default',
}
DIRECTIONS = ('warp', 'weft', 'bias')
LIMITS = {'stretch_percent': (0, 1000), 'recovery_percent': (0, 100), 'shrinkage_percent': (-100, 100)}
FORMULA_NAMES = {'f_thickness_mm', *('f_'+axis+'_'+key for axis in DIRECTIONS for key in LIMITS)}


def _object(value, keys, label):
    if not isinstance(value, dict) or set(value) - set(keys):
        raise ValueError('Некорректные поля материала: ' + label)


def _number(value, lo, hi, label):
    if type(value) not in (int, float) or not lo <= value <= hi or not math.isfinite(value):
        raise ValueError('Значение материала вне диапазона: ' + label)


def validate(value, *, saved=False):
    if saved and value == {'status': 'not_assigned'}:
        return value
    _object(value, ('fabric_index', 'properties'), 'material')
    if 'fabric_index' in value and (type(value['fabric_index']) is not int or value['fabric_index'] < 0):
        raise ValueError('Индекс ткани CLO должен быть целым неотрицательным числом')
    if 'properties' not in value:
        return value
    props = value['properties']
    _object(props, (*DIRECTIONS, 'thickness_mm', 'source'), 'properties')
    if not any(key in props for key in (*DIRECTIONS, 'thickness_mm')):
        raise ValueError('Укажите хотя бы одно известное свойство ткани')
    source = props.get('source')
    _object(source, ('kind', 'reference', 'method'), 'source')
    if source.get('kind') not in ('measured', 'supplier', 'estimated'):
        raise ValueError('Укажите тип источника свойств ткани')
    for key in ('reference', *(['method'] if 'method' in source else [])):
        if not isinstance(source.get(key), str) or not source[key].strip() or len(source[key]) > 500:
            raise ValueError('Укажите образец, источник или метод измерения ткани: ' + key)
    if 'thickness_mm' in props:
        _number(props['thickness_mm'], 0, 100, 'thickness_mm')
        if props['thickness_mm'] == 0:
            raise ValueError('Толщина ткани должна быть больше нуля')
    for axis in DIRECTIONS:
        if axis not in props:
            continue
        row = props[axis]
        _object(row, LIMITS, axis)
        if not row:
            raise ValueError('Укажите измеренное или оценённое свойство по направлению ' + axis)
        for key, number in row.items():
            _number(number, *LIMITS[key], axis + '.' + key)
        if row.get('shrinkage_percent') == 100:
            raise ValueError('Усадка должна быть меньше 100%')
    return value


def validate_saved(garment):
    validate(garment.get('material', {}), saved=True)
    if 'material' in garment['parameters']:
        validate(garment['parameters']['material'])
    for piece in garment['pieces']:
        validate(piece.get('material', {}), saved=True)
