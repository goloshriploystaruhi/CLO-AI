'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {createPreview}=require('../../app/pattern-preview-geometry.cjs');
function rectangle(width,height,x=0,y=0){return [[[x,y],[x+width,y]],[[x+width,y],[x+width,y+height]],[[x+width,y+height],[x,y+height]],[[x,y+height],[x,y]]].map(([start,end])=>({start,end}));}
function fixture(){return {id:'preview-test',name:'Проверка',version:1,qa_report:{valid:true},parameters:{width_mm:100},material:{fabric_index:0},pieces:[{id:'front-id',role:'front',name:'Перед',seam_contour:rectangle(100,200),cut_contour:rectangle(110,210,-5,-5),seams:{top:[0],side:[1]},cut_quantity:1,allowance_mm:5,grainline:[[50,40],[50,160]],notches:[{segment:0,t:.5}],internal_lines:[[[20,70],[80,70]]]}]};}
test('rectangle preview measures actual contours and uses one deterministic scale without mutating input',()=>{
 const g=fixture(),before=structuredClone(g),p=createPreview(g),piece=p.report.pieces[0];
 assert.equal(piece.seam_perimeter_mm,600);assert.equal(piece.cut_perimeter_mm,640);assert.equal(piece.seam_bounds_mm.width,100);assert.equal(piece.cut_bounds_mm.height,210);assert.equal(piece.seam_lengths_mm.top,100);assert.equal(piece.seam_lengths_mm.side,200);assert.equal(piece.length_error_bounds_mm.seam_perimeter,0);
 assert.equal(p.width,1600);assert(p.height<=4096);assert.equal(p.report.projection,'2d_pattern_layout');assert.equal(p.report.design_verified,false);assert(p.svg.includes('stroke-dasharray="3 1.5"'));assert(p.svg.includes('marker-start='));assert.deepEqual(g,before);assert.deepEqual(createPreview(g),p);
});
test('curved lengths use arc length, report its error bound, and preserve true cubic extrema',()=>{
 const g=fixture(),piece=g.pieces[0],curve=[{start:[0,0],end:[100,0],c1:[0,-100],c2:[100,-100]},...rectangle(100,100).slice(1)];
 piece.seam_contour=curve;piece.cut_contour=structuredClone(curve);piece.allowance_mm=0;piece.seams={cap:[0]};piece.grainline=[[50,20],[50,80]];
 const p=createPreview(g),row=p.report.pieces[0];assert(Math.abs(row.seam_lengths_mm.cap-200)<=row.length_error_bounds_mm.seams.cap);assert(Math.abs(row.seam_perimeter_mm-500)<=row.length_error_bounds_mm.seam_perimeter);assert.equal(row.seam_bounds_mm.top,-75);assert(p.svg.includes(' C 0 -100 100 -100 100 0'));
});
test('source fingerprint ignores QA time but invalidates changes in geometry, version and construction inputs',()=>{
 const g=fixture(),initial=createPreview(g).fingerprint;
 g.qa_report.at='later';g.readiness={fit_verified:false};assert.equal(createPreview(g).fingerprint,initial);
 for(const change of [g=>g.version++,g=>g.parameters.width_mm++,g=>g.material.fabric_index++,g=>g.measurement_snapshot={waist:{value:700,unit:'mm'}},g=>g.profile_context={sex:'female'},g=>g.design_bindings={revision:2},g=>g.pieces[0].name='Другой перед',g=>g.pieces[0].grainline[0][0]++]){const next=fixture();change(next);assert.notEqual(createPreview(next).fingerprint,initial);}
});
test('all 64 pieces retain their original curves and remain inside image bounds despite source layout translations',()=>{
 const g=fixture(),source=g.pieces[0];g.pieces=Array.from({length:64},(_,i)=>{const p=structuredClone(source);p.id='piece-'+i;p.role='panel_'+i;p.name='Панель '+i;const offset=i*500;for(const kind of ['cut_contour','seam_contour'])for(const segment of p[kind])for(const key of ['start','end'])segment[key][0]+=offset;p.grainline=p.grainline.map(([x,y])=>[x+offset,y]);p.internal_lines=p.internal_lines.map(line=>line.map(([x,y])=>[x+offset,y]));return p;});
 const preview=createPreview(g);assert.equal(preview.report.pieces.length,64);assert(preview.height<=4096);assert.equal(preview.report.layout.scale_px_per_mm>0,true);
 for(const cell of preview.report.layout.pieces){assert(cell.x_px>=0&&cell.y_px>=0);assert(cell.x_px+cell.width_px<=preview.width+.001);assert(cell.y_px+cell.height_px<=preview.height);assert(cell.drawing_bounds_px.left>=cell.x_px-.001);assert(cell.drawing_bounds_px.right<=cell.x_px+cell.width_px+.001);assert(cell.drawing_bounds_px.bottom<=cell.y_px+cell.height_px+.001);}
 assert.equal(new Set(preview.report.pieces.map(p=>p.seam_perimeter_mm)).size,1);
});
test('labels are escaped and malformed inputs cannot create partial or unbounded artifacts',()=>{
 const g=fixture();g.name='<script>alert(1)</script>';g.pieces[0].role='front<&';g.pieces[0].name='<image href="https://example.org"/>';
 const preview=createPreview(g);assert(!preview.svg.includes('<script>'));assert(!preview.svg.includes('<image '));assert(preview.svg.includes('&lt;image'));assert(!preview.svg.includes('href="https://'));
 for(const change of [g=>g.qa_report.valid=false,g=>g.version=0,g=>g.pieces=[],g=>g.pieces.push(structuredClone(g.pieces[0])),g=>g.pieces[0].cut_contour[0].start[0]=NaN,g=>g.pieces[0].seams.top=[99],g=>g.pieces[0].grainline=null,g=>g.parameters.width_mm=Infinity]){const broken=fixture();change(broken);assert.throws(()=>createPreview(broken));}
 const getter=fixture();let accessed=false;Object.defineProperty(getter.pieces[0],'name',{get(){accessed=true;return 'bad';}});assert.throws(()=>createPreview(getter));assert.equal(accessed,false);
});
