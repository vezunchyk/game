// Юніт-тести ядра (без редактора). Запуск: node core/tests/core.test.js
const S = require('../scene.js'), G = require('../geometry.js');
const project = { gridType:'iso', cellSize:64, floorH:64,
  tiles:{ wall:{w:64,h:96,pivotX:.5,pivotY:1,edgeAnchorT:.5}, floorT:{w:64,h:32,tag:'підлога'}, sh:{w:64,h:32}, tree:{w:64,h:96,pivotX:.5,pivotY:1}, beam:{w:64,h:32,folderId:'f1'} },
  tileFolders:[{id:'f1',name:'x',tag:'балка'}], placements:[] };
const ctx = S.makeContext(project);
const P = (id, tileId, y, o) => Object.assign({ id, tileId, x:0, y, z:1 }, o);
let fails = 0; const eq = (n, got, exp) => { const ok = got === exp; if(!ok) fails++; console.log((ok ? 'OK   ' : 'FAIL ') + n + (ok ? '' : '\n   got ' + got + '\n   exp ' + exp)); };
const names = r => r.order.map(o => o.kind === 'actor' ? 'ACTOR' : o.p.id).join(' < ');
const O = (l, a, v) => names(S.order(ctx, l, a || [], { viewer:v }));
// anchor: tile edgeAnchorT .5 = нижня вершина ромба = (0, +16)
eq('anchor нижня вершина', JSON.stringify(G.anchor(ctx.grid, project.tiles.wall)), '{"x":0,"y":16}');
eq('anchor + ancDy', JSON.stringify(G.anchor(ctx.grid, { edgeAnchorT:.5, ancDy:-4 })), '{"x":0,"y":12}');
eq('lift лише для групи', G.lift({group:'h',floor:2}, 64) + '/' + G.lift({floor:2}, 64), '64/0');
const b = G.bbox(ctx.grid, project.tiles.tree, P('t','tree',100,{group:'h',floor:2}), 64);
eq('bbox піднято на поверх', b.y1, 100 - 64);
eq('без групи: за y', O([P('c','tree',90),P('a','tree',10),P('b','wall',50)]), 'a < b < c');
eq('підлога під усім, балка над усім', O([P('tree','tree',500),P('beam','beam',0),P('ground','floorT',900)]), 'ground < tree < beam');
eq('тінь між землею і стоячими', O([P('tree','tree',10),P('shad','sh',900,{shadowOf:'tree'}),P('ground','floorT',700)]), 'ground < shad < tree');
eq('підлога 2 над стіною 1 (група)', O([P('wall1','wall',116,{group:'h',floor:1}),P('slab2','floorT',100,{group:'h',floor:2}),P('tree','tree',50)]), 'tree < wall1 < slab2');
const house = [P('back','wall',60,{group:'h',floor:1}),P('w1','wall',100,{group:'h',floor:1}),P('w2','wall',100,{group:'h',floor:2})];
eq('дерево спереду над будинком', O(house.concat([P('t','tree',150)])), 'back < w1 < w2 < t');
eq('дерево ззаду під будинком', O(house.concat([P('t','tree',20)])), 't < back < w1 < w2');
eq('актор поза групою за y ніг', O([P('front','wall',130),P('behind','wall',80),P('floor','floorT',500)], [{x:0,y:100,floor:1}], 0), 'floor < behind < ACTOR < front');
// всередині будинку: тайл підлоги 1 поверху в центрі (0,0): bbox центр (0, y0+16.5)
const L = [P('f1','floorT',0,{group:'h',floor:1}),P('f2','floorT',0,{group:'h',floor:2}),P('r','wall',0,{group:'h',isRoof:true}),P('wall','wall',60,{group:'h',floor:1})];
const b1 = G.bbox(ctx.grid, project.tiles.floorT, L[0], 64), cy = Math.round(b1.y0 + 16.5);
const r = S.order(ctx, L, [{x:0,y:cy,floor:1}], { viewer:0 });
eq('всередині: верх і дах сховані', names(r), 'f1 < ACTOR < wall');
eq('inside', r.inside.join(','), 'h');
const out = S.order(ctx, L, [{x:900,y:900,floor:1}], { viewer:0 });
eq('поза будинком: все видно', out.order.length, 5);
eq('actorDrawPos піднімає на поверх', S.actorDrawPos(ctx, {x:5,y:100,floor:2}).y, 36);
console.log(fails ? 'FAILS: ' + fails : 'ALL PASS'); process.exit(fails ? 1 : 0);
