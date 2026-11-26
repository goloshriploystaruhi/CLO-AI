"""Reproducible, bounded cutting and sewing instructions for a flat pattern."""
import math

from contour_engine import Contour, Point, SegmentChain, validate_polygon
from garment_engine import deserialize, serialize
from .pattern_constraints import check as check_constraints


FLATNESS = .05


def describe():
    return {
        'version':1, 'coverage':'Declare one row for every final piece role.',
        'piece':{'cut':{'mode':'single|mirror_pair|on_fold','quantity':'1..8; exactly 2 for mirror_pair',
                        'seam':'required solely for on_fold'},
                 'allowances':{'named_seam':'number/formula 3..40 mm; others use the default'},
                 'hem':{'seam':'straight with square ends','depth_mm':'8..45','turn_under_mm':'4..18; no wider than depth'},
                 'bevel':'optional source segment indices at convex corners, indexed by outgoing segment',
                 'marks':[{'id':'stable label','seam':'named seam','position':'arc-length fraction 0.05..0.95',
                           'kind':'single|double|match'}]},
        'closure':{'id':'stable label','type':'centered_zipper',
                   'a':{'role':'piece role','seam':'straight opening','upper':'start|end'}, 'b':'same as a',
                   'zipper_mm':'80..1000 tooth length','top_gap_mm':'5..20','bottom_gap_mm':'5..25',
                   'facings':'optional {a:{role,seam,upper},b:{role,seam,upper}} with sewn top connection'},
        'root':{'version':1,'pieces':{'final_role':'piece row'},'closures':'optional array up to 4',
                'instructions':'1..10 short sewing steps that complete the particular design'},
        'rules':['Do not stitch the fold, finished hem, or zipper opening as a permanent sewing_graph link.',
                 'Zipper openings must total the tooth length plus the two clearances. Use at least 12 mm of allowance on both sides.',
                 'Use explicit construction roles for all facings, bands and other needed pieces.',
                 'No physical fitting, expert approval or automatic native sewing is inferred.']
    }


def cross(a,b):
    return a.x*b.y-a.y*b.x


def vector(a,b):
    return Point(b.x-a.x,b.y-a.y)


def add(a,b,multiplier=1):
    return Point(a.x+b.x*multiplier,a.y+b.y*multiplier)


def coords(p):
    return [p.x,p.y]


def winding(points):
    return math.copysign(1,sum(cross(a,b) for a,b in zip(points,points[1:]+points[:1])))


def offset_profile(contour, widths, bevel):
    """Offset each flattened edge, with explicit straight steps and bevels."""
    if not isinstance(widths,list) or len(widths)!=len(contour.segments) or any(
        type(w) not in (int,float) or not math.isfinite(w) or not 0<=w<=63 for w in widths
    ):
        raise ValueError('Некорректная карта припусков')
    if not isinstance(bevel,list) or any(type(i) is not int or not 0<=i<len(widths) for i in bevel) or len(set(bevel))!=len(bevel):
        raise ValueError('Некорректные индексы скошенных углов')
    pts, owners, starts = [], [], set()
    for i,segment in enumerate(contour.segments):
        starts.add(len(pts))
        flat=segment.flatten(FLATNESS)[:-1]
        pts.extend(flat);owners.extend([i]*len(flat))
    validate_polygon(pts)
    sign=winding(pts)
    lines=[]
    for a,b,i in zip(pts,pts[1:]+pts[:1],owners):
        d=vector(a,b);length=a.distance(b)
        t=Point(d.x/length,d.y/length)
        lines.append((t,Point(sign*t.y*widths[i],-sign*t.x*widths[i])))
    result=[]
    for i,p in enumerate(pts):
        u,na=lines[i-1];v,nb=lines[i]
        a,b=add(p,na),add(p,nb)
        den=cross(u,v)
        explicit=i in starts and owners[i] in bevel
        if explicit and (sign*den<=1e-8 or not min(widths[owners[i-1]],widths[owners[i]])>0):
            raise ValueError('Скос применим только к выпуклому углу между двумя припусками')
        if abs(den)<1e-10:
            if u.x*v.x+u.y*v.y<0:
                raise ValueError('Припуск примыкает к развороту среза')
            corner=[a,b] if a.distance(b)>.001 else [a]
        elif explicit:
            corner=[a,b]
        else:
            q=add(a,u,cross(vector(a,b),v)/den)
            if q.distance(p)>8*max(1,widths[owners[i-1]],widths[owners[i]]):
                raise ValueError('Припуск образует острый выброс; проверьте угол и ширины')
            corner=[q]
        result.extend(corner)
    validate_polygon(result)
    return Contour.polygon(result)


def seam(piece, name):
    if not isinstance(name,str) or name not in piece.get('seams',{}):
        raise ValueError('Нет именованного среза '+str(name)+' на детали '+piece['role'])
    contour=deserialize(piece['seam_contour'])
    ids=piece['seams'][name]
    return ids, SegmentChain(tuple(contour.segments[i] for i in ids))


def straight(chain,label):
    a,b=chain.segments[0].start,chain.segments[-1].end
    if any(s.c1 is not None for s in chain.segments) or abs(a.distance(b)-chain.length())>1e-6:
        raise ValueError(label+': требуется прямой срез без перегиба')
    return a,b


def mm(value,env,limits,label):
    from parametric_design import expression

    n=expression(value,env,label)
    if not limits[0]<=n<=limits[1]:
        raise ValueError('{}: допустимо {}–{} мм'.format(label,*limits))
    return n


def locate(chain, distance):
    if distance<=1e-8: return chain.segments[0].start,chain.segments[0].tangent(0)
    if distance>=chain.length()-1e-8: return chain.segments[-1].end,chain.segments[-1].tangent(1)
    index,t,p=chain.position(distance)
    return p,chain.segments[index].tangent(t)


def mark_stroke(contour,p,tangent):
    sign=winding([s.start for s in contour.segments])
    n=Point(sign*tangent.y,-sign*tangent.x)
    hits=[]
    for s in contour.segments:
        edge=vector(s.start,s.end);d=cross(n,edge)
        if abs(d)<1e-10: continue
        delta=vector(p,s.start)
        along,within=cross(delta,edge)/d,cross(delta,n)/d
        if along>=-1e-7 and -1e-7<=within<=1+1e-7:
            hits.append(along)
    space=min(hits,default=0)
    if space<2:
        raise ValueError('Надсечка требует минимум 2 мм до среза')
    outer=add(p,n,space)
    return [coords(outer),coords(add(outer,n,-min(3,space-1)))]


def reserved(unavailable,piece,ids,label):
    if any((piece['role'],i) in unavailable for i in ids):
        raise ValueError(label+': участок уже используется стачным швом, сгибом, подгибом или другой застёжкой')
    unavailable.update((piece['role'],i) for i in ids)


def apply_piece(piece,row,env,unavailable):
    from parametric_design import identifier, strict

    strict(row,{'cut','allowances','hem','bevel','marks'},{'cut'},'Подготовка детали')
    cut=row['cut'];strict(cut,{'mode','quantity','seam'},{'mode','quantity'},'Раскрой')
    mode,quantity=cut['mode'],cut['quantity']
    if mode not in ('single','mirror_pair','on_fold') or type(quantity) is not int or not 1<=quantity<=8 or mode=='mirror_pair' and quantity!=2 or (mode=='on_fold')!=('seam' in cut):
        raise ValueError('Раскрой: неверный режим, количество или срез сгиба')
    contour=deserialize(piece['seam_contour'])
    sign=winding([Point(x,y) for x,y,_ in contour.clo_points(FLATNESS)])
    widths=[piece['allowance_mm']]*len(contour.segments);covered=set()
    allowances=row.get('allowances',{})
    if not isinstance(allowances,dict) or len(allowances)>64: raise ValueError('Некорректный список припусков')
    for name,value in allowances.items():
        ids,_=seam(piece,name)
        if covered.intersection(ids): raise ValueError('Припуск одного участка задан дважды')
        for i in ids: widths[i]=mm(value,env,(3,40),'Припуск '+name)
        covered.update(ids)
    guides=[];hem_data=None
    if mode=='on_fold':
        name=cut['seam'];ids,chain=seam(piece,name)
        a,b=straight(chain,'Крой на сгибе')
        check_constraints([piece],[{'type':'fold','piece':piece['role'],'seam':name,'tolerance_deg':.1}])
        axis=vector(a,b);grain=vector(*[Point(*p) for p in piece['grainline']])
        if abs(cross(axis,grain))>math.sin(math.radians(.1))*a.distance(b)*math.hypot(grain.x,grain.y):
            raise ValueError('Долевая должна быть параллельна сгибу ткани')
        if covered.intersection(ids): raise ValueError('Участок сгиба ткани не получает припуск')
        reserved(unavailable,piece,ids,'Сгиб ткани')
        for i in ids: widths[i]=0
        guides.append({'kind':'cut_fold','id':'Сгиб ткани','points':[coords(a),coords(b)]})
    if 'hem' in row:
        hem=row['hem'];strict(hem,{'seam','depth_mm','turn_under_mm'},{'seam','depth_mm','turn_under_mm'},'Двойной подгиб')
        name=hem['seam'];ids,chain=seam(piece,name)
        a,b=straight(chain,'Подгиб')
        if contour.segments[(ids[0]-1)%len(widths)].c1 or contour.segments[(ids[-1]+1)%len(widths)].c1:
            raise ValueError('Подгиб поддерживает только прямые соседние срезы')
        check_constraints([piece],[{'type':'fold','piece':piece['role'],'seam':name,'tolerance_deg':.02}])
        depth=mm(hem['depth_mm'],env,(8,45),'Глубина подгиба');turn=mm(hem['turn_under_mm'],env,(4,18),'Первый подворот')
        if turn>depth or covered.intersection(ids):
            raise ValueError('Припуск подгиба определяется только глубиной и подворотом; подворот не шире глубины')
        reserved(unavailable,piece,ids,'Подгиб')
        for i in ids: widths[i]=depth+turn
        t=chain.segments[0].tangent(0);n=Point(sign*t.y,-sign*t.x)
        guides.extend([{'kind':'hem_fold','id':'Подгиб {:g} мм'.format(depth),'points':[coords(a),coords(b)]},
                       {'kind':'hem_turn','id':'Подворот {:g} мм'.format(turn),'points':[coords(add(p,n,depth)) for p in (a,b)]}])
        hem_data={'seam':name,'depth_mm':depth,'turn_under_mm':turn}
    bevel=row.get('bevel',[])
    outline=offset_profile(contour,widths,bevel)
    marks=[];seen=set()
    declarations=row.get('marks',[])
    if not isinstance(declarations,list) or len(declarations)>24: raise ValueError('До 24 технологических меток на деталь')
    for mark in declarations:
        strict(mark,{'id','seam','position','kind'},{'id','seam','position','kind'},'Технологическая метка')
        uid=identifier(mark['id'],'имя метки')
        if uid in seen or mark['kind'] not in ('single','double','match'): raise ValueError('Повтор или неизвестный вид метки')
        seen.add(uid)
        ids,chain=seam(piece,mark['seam'])
        if not min(widths[i] for i in ids)>0: raise ValueError('На сгибе ткани технологические метки среза недопустимы')
        fraction=mm(mark['position'],env,(.05,.95),'Доля длины')
        length=chain.length();point,t=locate(chain,length*fraction)
        offsets=(-1.5,1.5) if mark['kind']=='double' else (0,)
        strokes=[]
        if mark['kind']!='match':
            for dx in offsets:
                at=length*fraction+dx
                if not 1<at<length-1: raise ValueError('Надсечка слишком близко к углу')
                p,tangent=locate(chain,at)
                strokes.append(mark_stroke(outline,p,tangent))
        marks.append({'id':uid,'kind':mark['kind'],'point':coords(point),'strokes':strokes})
    piece['cut_contour']=serialize(outline);piece['cut_quantity']=quantity
    piece['production']={'version':1,'cut':dict(cut),'allowance_by_segment_mm':widths,'allowances':{name:widths[seam(piece,name)[0][0]] for name in allowances},
                         'bevel':list(bevel),'guides':guides,'marks':marks,**({'hem':hem_data} if hem_data else {})}


def closure_end(ref,pieces):
    from parametric_design import strict

    strict(ref,{'role','seam','upper'},{'role','seam','upper'},'Срез застёжки')
    p=pieces.get(ref['role'])
    if p is None or ref['upper'] not in ('start','end'): raise ValueError('Не найдена деталь застёжки или не задан верх')
    ids,chain=seam(p,ref['seam']);a,b=straight(chain,'Молния')
    return p,ids,chain,a if ref['upper']=='start' else b


def facing_attached(body,upper,face,face_upper,parts,graph):
    for edge in graph:
        pair=[edge['a'],edge['b']]
        if {parts[end['piece']]['role'] for end in pair}!={body['role'],face['role']} or any('segments' not in end for end in pair):
            continue
        locations=[]
        for end in pair:
            p=parts[end['piece']];c=deserialize(p['seam_contour'])
            points=[c.segments[end['segments'][0]].start,c.segments[end['segments'][-1]].end]
            target=upper if p['role']==body['role'] else face_upper
            locations.append(next((i for i,pos in enumerate(points) if pos.distance(target)<1e-6),None))
        if None not in locations and (locations[0]==locations[1])==(edge['direction']=='same'):
            return True
    return False


def apply(plan,parts,graph,env):
    from parametric_design import identifier, strict, text

    strict(plan,{'version','pieces','closures','instructions'},{'version','pieces','instructions'},'Технологический комплект')
    if type(plan['version']) is not int or plan['version']!=1: raise ValueError('Неизвестная версия технологического комплекта')
    pieces={p['role']:p for p in parts};declarations=plan['pieces']
    if not isinstance(declarations,dict) or set(declarations)!=set(pieces): raise ValueError('Укажите технологию раскроя каждой итоговой детали')
    unavailable={(parts[end['piece']]['role'],i) for row in graph for end in (row['a'],row['b']) for i in end.get('segments',[])}
    for role,row in declarations.items():
        apply_piece(pieces[role],row,env,unavailable)
    instructions=plan['instructions']
    if not isinstance(instructions,list) or not 1<=len(instructions)<=10: raise ValueError('Нужно от 1 до 10 операций сборки')
    closures=plan.get('closures',[]);resolved=[];seen=set()
    if not isinstance(closures,list) or len(closures)>4: raise ValueError('Допустимо до 4 молний')
    for row in closures:
        required={'id','type','a','b','zipper_mm','top_gap_mm','bottom_gap_mm'}
        strict(row,required|{'facings'},required,'Застёжка')
        cid=identifier(row['id'],'ID застёжки')
        ends={side:closure_end(row[side],pieces) for side in ('a','b')}
        if cid in seen or row['type']!='centered_zipper' or ends['a'][0]['role']==ends['b'][0]['role']:
            raise ValueError('Молния требует уникальный ID и две разные детали')
        seen.add(cid)
        length=mm(row['zipper_mm'],env,(80,1000),'Длина зубьев')
        top=mm(row['top_gap_mm'],env,(5,20),'Верхний зазор');bottom=mm(row['bottom_gap_mm'],env,(5,25),'Нижний зазор')
        faces=row.get('facings',{})
        if 'facings' in row: strict(faces,{'a','b'},{'a','b'},'Обтачки молнии')
        for side in ('a','b'):
            ref=row[side];p,ids,chain,upper=ends[side]
            reserved(unavailable,p,ids,'Открытый участок молнии')
            if abs(chain.length()-(length+top+bottom))>.05 or min(p['production']['allowance_by_segment_mm'][i] for i in ids)<12:
                raise ValueError('Молния: длина открытия должна равняться зубьям и двум зазорам; припуск от 12 мм')
            if faces:
                f,fids,fchain,fupper=closure_end(faces[side],pieces)
                if f['role']==p['role'] or not 20<=fchain.length()<=length or not facing_attached(p,upper,f,fupper,parts,graph):
                    raise ValueError('Обтачка должна соединяться с верхом стороны молнии и иметь длину 20 мм – длина зубьев')
                reserved(unavailable,f,fids,'Обтачка на молнии')
            marks=p['production']['marks']
            for kind,distance in (('zip_top',top),('zip_bottom',top+length)):
                along=distance if ref['upper']=='start' else chain.length()-distance
                point,_=locate(chain,along)
                marks.append({'id':cid+'_'+kind,'kind':kind,'point':coords(point),'strokes':[]})
        resolved.append({'id':cid,'type':row['type'],'a':row['a'],'b':row['b'],'zipper_mm':length,
                         'top_gap_mm':top,'bottom_gap_mm':bottom,**({'facings':faces} if faces else {})})
    return {'version':1,'closures':resolved,'instructions':[text(x,'операция сборки',210) for x in instructions],
            'expert_verified':False}
