"""Experimental 2D foundations driven by explicit, sided anthropometry."""
import copy
import json
import math
from pathlib import Path

from contour_engine import Point, Segment
from garment_engine import deserialize


CONTRACT=json.loads(Path(__file__).with_name('individual-foundations.json').read_text(encoding='utf-8'))
RECIPES=CONTRACT['recipes']
SKIRT='individual_skirt_v1'
TORSO='individual_sleeveless_v1'
REGIONS=('front','back')
SIDES=('left','right')


def catalog():
    return [{'id':key,'name':r['name'],'category':r['category'],'roles':r['roles'],
             'required_measurements':r['required_measurements'],'required_parameters':list(r['parameters']),
             'default_parameters':{k:v['default'] for k,v in r['parameters'].items()},
             'measurement_policy':'Explicit sided readings. Estimated and substituted measurements require measured replacements.',
             'status':'experimental','fit_verified':False,'sewing_ready':False,
             'limitations':r['limitations']} for key,r in RECIPES.items()]


def bounded(value,definition,label):
    if type(value) not in (int,float) or not math.isfinite(value) or not definition['min']<=value<=definition['max']:
        raise ValueError('{}: требуется значение {}–{} {}'.format(label,definition['min'],definition['max'],definition.get('unit','мм')))
    return float(value)


def parameters(recipe, values, complete):
    definitions=recipe['parameters']
    if not isinstance(values,dict) or set(values)-set(definitions) or complete and set(values)!=set(definitions):
        raise ValueError('Неизвестные или отсутствующие параметры индивидуальной основы')
    return {key:bounded(value,definitions[key],definitions[key]['label']) for key,value in values.items()}


def make_recipe(key, overrides=None):
    if not isinstance(key,str) or key not in RECIPES:
        raise ValueError('Неизвестная проверяемая основа: '+str(key))
    r=RECIPES[key];p={k:v['default'] for k,v in r['parameters'].items()}
    p.update(parameters(r,{} if overrides is None else overrides,False))
    return {'version':1,'recipe':key,'name':r['name'],'category':r['category'],'measurements':list(r['required_measurements']),
            'parameters':p,'parameter_labels':{k:v['label'] for k,v in r['parameters'].items()},
            'seam_allowance_mm':'p_seam_allowance_mm','pieces':[],'notes':list(r['limitations'])}


def validate_recipe(design):
    key=design.get('recipe')
    allowed={'version','recipe','name','category','measurements','parameters','pieces','parameter_labels',
             'seam_allowance_mm','material','notes','sources','operations','pattern_checks','assembly_groups','intended_sex'}
    required={'version','recipe','name','category','measurements','parameters','pieces'}
    if not isinstance(key,str) or key not in RECIPES or set(design)-allowed or required-set(design):
        raise ValueError('Неизвестная индивидуальная основа или поля схемы')
    r=RECIPES[key]
    if type(design['version']) is not int or design['version']!=1 or design['category']!=r['category'] or design['pieces']!=[]:
        raise ValueError('Детали индивидуальной основы рассчитывает рецепт, передайте pieces=[]')
    if design['measurements']!=r['required_measurements']:
        raise ValueError('Список мерок индивидуального рецепта менять нельзя')
    p=parameters(r,design['parameters'],True)
    if design.get('seam_allowance_mm','p_seam_allowance_mm') not in ('p_seam_allowance_mm',p['seam_allowance_mm']):
        raise ValueError('Припуск должен совпадать с параметром индивидуального рецепта')
    return p


def measured(profile,recipe):
    result={}
    for key in recipe['required_measurements']:
        spec=CONTRACT['measurements'][key]
        entry=profile['measurements'][key]
        if entry.get('source') in ('estimated','calculated') or entry.get('status')=='disputed':
            raise ValueError(spec['name']+': нужна измеренная мерка')
        if entry.get('unit')!=spec['unit']:
            raise ValueError(spec['name']+': неверная размерность')
        result[key]=bounded(entry.get('value'),spec,spec['name'])
    return result


def side_shapes(m,p):
    from patternmaking_recipes import _quarter

    if p['zipper_length_mm']>=m['hip_balance_back']+p['hem_below_hip_mm']-40:
        raise ValueError('Открытие застёжки слишком длинное для заднего полотнища')
    q={}
    for side in SIDES:
        hip={r:m['hip_arc_'+r+'_'+side]+p['hip_ease_mm']/4 for r in REGIONS}
        waist={r:m['waist_arc_'+r+'_'+side]+p['waist_ease_mm']/4 for r in REGIONS}
        smallest=min(hip[r]-waist[r] for r in REGIONS)
        if smallest<-1e-7:
            raise ValueError('Четвертная дуга талии шире линии бёдер: нужна другая основа')
        suppression=min(p['max_side_suppression_mm'],max(0.,smallest-8))
        ys=-m['hip_balance_'+side]
        for region in REGIONS:
            y0=-m['hip_balance_'+region]
            if abs(y0-ys)>60:
                raise ValueError('Разница высот талии у центра и сбоку больше рабочего диапазона 60 мм')
            q[region,side]=_quarter(region,hip[region],waist[region],-ys,p,(y0,ys,0,p['hem_below_hip_mm'],suppression))
    return q


def relation(a,sa,b,sb,direction='same'):
    return {'a':{'piece':a,'seam':sa},'b':{'piece':b,'seam':sb},'direction':direction,'tolerance_mm':.02}


def skirt_pieces(m,p):
    from patternmaking_recipes import _front

    quarters=side_shapes(m,p)
    pieces=[_front(quarters['front','right'],quarters['front','left'])]
    relations=[]
    checks=[]
    for side in SIDES:
        role='back_'+side;back=quarters['back',side]
        piece={'role':role,'name':'Заднее полотнище, '+('левое' if side=='left' else 'правое'),
               'points':back['points'],'segments':back['segments'],
               'seams':{'side':[i for i,s in enumerate(back['segments']) if s['name'].startswith('side_')]},
               'grainline':[[back['hip']/2,10],[back['hip']/2,back['hem_y']-20]]}
        if side=='left': piece['mirror']='y'
        pieces.append(piece)
        relations.append(relation('front','side_'+side,role,'side','reverse' if side=='left' else 'same'))
        for region in REGIONS:
            prefix=side+'_' if region=='front' else ''
            for span in quarters[region,side]['waist_spans']:
                checks.append({'piece':'front' if region=='front' else role,'metric':'seam_length','seam':prefix+span['name'],
                               'expected':span['length_mm'],'tolerance_mm':.01})
    relations.append(relation('back_left','center_seam','back_right','center_seam'))
    return pieces,relations,checks


def half_torso(region,side,center,m,p):
    balance=m['torso_balance_'+region+'_'+side]
    width=m['chest_arc_'+region+'_'+side]+p['chest_ease_mm']/4
    waist=m['waist_arc_'+region+'_'+side]+p['waist_ease_mm']/4
    side_length=m['side_underarm_'+side]
    shoulder=m['shoulder_length_'+side]
    slope=math.radians(m['shoulder_slope_'+side])
    neck=Point(p['neck_half_width_mm'],-balance)
    arm=Point(neck.x+shoulder*math.cos(slope),neck.y+shoulder*math.sin(slope))
    dx=width-waist
    if abs(dx)>min(90,side_length*.40):
        raise ValueError('Дуги груди и талии требуют более выраженного моделирования бока')
    armpit=Point(width,-math.sqrt(side_length**2-dx**2))
    if armpit.y-center.y<20 or armpit.y-arm.y<30 or width-arm.x<10:
        raise ValueError('Мерки плеча, баланса и бока не оставляют места для выреза или проймы')
    neck_curve=Segment(center,neck,Point(neck.x*.46,center.y),Point(neck.x*.82,neck.y+.34*(center.y-neck.y)))
    dy=armpit.y-arm.y
    armscye=Segment(arm,armpit,Point(arm.x-8,arm.y+dy*.39),Point(armpit.x-12,armpit.y-dy*.18))
    end=Point(waist,0)
    return [neck_curve,Segment(neck,arm),armscye,Segment(armpit,end),Segment(end,Point(0,0))]


def torso_pieces(m,p):
    from .component_library import segments_piece

    pieces=[];checks=[]
    indexes={'neck_right':[0],'shoulder_right':[1],'armhole_right':[2],'side_right':[3],'waist_right':[4],
             'waist_left':[5],'side_left':[6],'armhole_left':[7],'shoulder_left':[8],'neck_left':[9]}
    for region in REGIONS:
        balances=[m['torso_balance_'+region+'_'+s] for s in SIDES]
        if abs(balances[0]-balances[1])>75:
            raise ValueError('Разница вертикалей плечо–талия больше рабочего диапазона 75 мм')
        # Neck drop is a stated garment parameter measured from the lower
        # neck/shoulder point. Both body points keep their own heights.
        center=Point(0,-min(balances)+p[region+'_neck_drop_mm'])
        right=half_torso(region,'right',center,m,p)
        left=half_torso(region,'left',center,m,p)
        outline=right+[s.reversed().mapped(lambda v:Point(-v.x,v.y)) for s in reversed(left)]
        pieces.append(segments_piece(region,'Перед до талии' if region=='front' else 'Спинка до талии',outline,indexes))
        for side in SIDES:
            targets={'shoulder':m['shoulder_length_'+side],'side':m['side_underarm_'+side],
                     'waist':m['waist_arc_'+region+'_'+side]+p['waist_ease_mm']/4}
            for key,target in targets.items():
                checks.append({'piece':region,'metric':'seam_length','seam':key+'_'+side,'expected':target,'tolerance_mm':.01})
    return pieces,[relation('front',key+'_'+side,'back',key+'_'+side) for key in ('shoulder','side') for side in SIDES],checks


def expand(profile,design):
    p=validate_recipe(design);m=measured(profile,RECIPES[design['recipe']])
    expanded={key:copy.deepcopy(value) for key,value in design.items() if key!='recipe'}
    pieces,relations,checks=(skirt_pieces if design['recipe']==SKIRT else torso_pieces)(m,p)
    expanded.update(pieces=pieces,relations=relations,checks=checks)
    return expanded


def piece_segment(piece,name):
    return deserialize(piece['seam_contour']).segments[piece['seams'][name][0]]


def decorate(result,profile,design):
    from patternmaking_recipes import attach_darts

    garment=result['garment'];parts={piece['role']:piece for piece in garment['pieces']}
    p=validate_recipe(design);key=design['recipe'];m=measured(profile,RECIPES[key])
    rows=[];extra={}
    if key==SKIRT:
        q=side_shapes(m,p)
        closed,dart_count=attach_darts(garment,{
            'front':[('right_',1,0,q['front','right']),('left_',-1,0,q['front','left'])],
            'back_left':[('',-1,0,q['back','left'])], 'back_right':[('',1,0,q['back','right'])]
        })
        extra={'waist_closed_mm':closed,'dart_count':dart_count,'hip_level_mm':0.}
        for region in REGIONS:
            for side in SIDES:
                piece=parts['front' if region=='front' else 'back_'+side]
                prefix=side+'_' if region=='front' else ''
                segment=piece_segment(piece,prefix+'side_lower')
                hip=segment.end if region=='front' and side=='left' else segment.start
                segment=piece_segment(piece,prefix+'side_upper')
                waist=segment.end if region=='front' and side=='left' else segment.start
                segment=piece_segment(piece,prefix+'waist_0')
                center=segment.end if region=='front' and side=='left' else segment.start
                contour=deserialize(piece['seam_contour'])
                arc=sum(contour.segments[piece['seams'][prefix+span['name']][0]].length(.0005) for span in q[region,side]['waist_spans'])
                rows.append({'region':region,'side':side,'waist_line_mm':arc,'hip_span_mm':abs(hip.x),
                             'side_waist_height_mm':hip.y-waist.y,'center_waist_height_mm':hip.y-center.y})
    else:
        for region in REGIONS:
            for side in SIDES:
                piece=parts[region]
                shoulder=piece_segment(piece,'shoulder_'+side)
                neck,arm=(shoulder.end,shoulder.start) if side=='left' else (shoulder.start,shoulder.end)
                outer=piece_segment(piece,'side_'+side)
                under,waist=(outer.end,outer.start) if side=='left' else (outer.start,outer.end)
                rows.append({'region':region,'side':side,'waist_line_mm':abs(waist.x),'chest_span_mm':abs(under.x),
                             'balance_mm':waist.y-neck.y,'shoulder_slope_deg':math.degrees(math.atan2(arm.y-neck.y,abs(arm.x-neck.x))),
                             'shoulder_length_mm':shoulder.length(),'side_length_mm':outer.length()})
    garment['recipe_details']={'id':key,'individual_balance':True,'quarters':rows,**extra,
                               'fit_verified':False,'sewing_ready':False}
