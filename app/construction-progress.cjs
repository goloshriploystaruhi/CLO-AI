'use strict';
const actions={search_sources:'Ищу материалы по конструкции.',read_web_source:'Изучаю выбранный источник.',get_body_profile:'Проверяю профиль и мерки.',get_required_measurements:'Проверяю необходимые мерки.',get_construction_capabilities:'Подбираю способ построения.',trial_pattern_design:'Рассчитываю пробную конструкцию и проверяю геометрию.',trial_garment:'Рассчитываю пробный комплект и проверяю сопряжения.',get_pattern_piece:'Проверяю выбранную деталь.',get_garment:'Проверяю текущую конструкцию.',save_pattern_work_order:'Сохраняю требования к изделию.',get_design_recipe:'Изучаю сохранённую схему.',read_patternmaking_knowledge:'Изучаю методику построения.',read_tailoring_knowledge:'Проверяю технологию изготовления.',read_garment_patternmaking:'Изучаю правила конструкции.'};
function message(event){
 if(event.kind==='working'&&event.action==='get_garment_components')return 'Проверяю узлы изделия, параметры и зависимости.';
 if(event.kind==='working'&&event.action==='preflight')return 'Выполняю предварительный расчёт и проверку конструкции.';
 if(event.kind==='working'&&event.action==='read_construction_checkpoint')return 'Возвращаюсь к сохранённой конструкции и результатам проверки.';
 if(event.kind==='assistant'&&typeof event.message==='string')return 'План: '+event.message.slice(0,2000);
 if(event.kind==='working')return actions[event.action]||'';
 if(event.kind==='recovery')return 'Проверка обнаружила проблему. Разбираю причину и подбираю исправление.';
 if(['memory','capability','reference'].includes(event.kind)&&event.message)return event.message;
 if(event.kind==='preflight')return event.result?.needs_input?'Для продолжения нужны дополнительные данные.':event.result?.valid===true?'Предварительная проверка пройдена. Передача в CLO ещё не выполнена.':'Предварительная проверка обнаружила проблему. Конструкция пока не передана в CLO.';
 return '';
}
module.exports={message};
