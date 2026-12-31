/**
 * The moving pictures in What's New: a small RefBoard that acts a new feature
 * out. A release note asks for one with `visual`, and an update that leads with
 * one opens What's New by itself, once.
 *
 * Each is drawn, not filmed: an SVG and CSS keyframes in a shadow root, so it
 * takes the user's theme from the page's own colour variables, stays sharp at
 * any size and adds nothing to download. Without its animation a scene rests on
 * its last frame, which is also what "reduce motion" shows. What that frame must
 * show carries the class `ends`, and smoke-whats-new-notes.mjs checks it.
 */

/* ---------- little photographs for the board ---------- */

const PHOTOS = {
  sunset: ['0 0 120 80', `
    <rect width="120" height="80" fill="url(#sunset)"/><circle cx="82" cy="40" r="11" fill="#ffe6b0"/>
    <path d="M0 58 26 42l22 13 26-18 46 26v17H0Z" fill="#5b2f57"/><path d="M0 70 34 54l30 14 26-10 30 12v10H0Z" fill="#2f1b3a"/>`],
  forest: ['0 0 80 110', `
    <rect width="80" height="110" fill="url(#forest)"/>
    <path d="M12 110V66L4 66 16 40 28 66h-8v44ZM58 110V58h-9l14-32 14 32h-9v52Z" fill="#2c5a4b"/>
    <path d="M34 110V76h-10l16-38 16 38H46v34Z" fill="#173b32"/>`],
  sea: ['0 0 160 70', `
    <rect width="160" height="70" fill="url(#sea)"/><circle cx="46" cy="24" r="8" fill="#fff6dc"/>
    <path d="M0 40h160v30H0Z" fill="#1d5f86"/><path d="M34 44h24M28 50h36M38 56h18M96 48h30M104 58h36" stroke="#bfe6f2" stroke-width="1.6" stroke-linecap="round" opacity=".75"/>
    <path d="M112 40l26-16 22 16Z" fill="#24445f"/>`],
  street: ['0 0 110 80', `
    <rect width="110" height="80" fill="#1a1430"/><path d="M0 14h30v66H0ZM80 6h30v74H80Z" fill="#2b2050"/>
    <path d="M6 24h8v12H6ZM18 24h8v12h-8ZM6 44h8v12H6ZM88 18h8v14h-8ZM100 40h6v14h-6Z" fill="#ff6bb0"/>
    <path d="M18 44h8v12h-8ZM100 18h6v14h-6ZM88 40h8v14h-8Z" fill="#54d8f0"/>
    <path d="M30 80 50 46h10l20 34Z" fill="#3a2b6a"/><circle cx="55" cy="40" r="7" fill="#ffd9f0"/>`],
  dunes: ['0 0 100 140', `
    <rect width="100" height="140" fill="url(#dunes)"/><path d="M0 78C30 58 58 92 100 66v74H0Z" fill="#c98a4b"/>
    <path d="M0 104c34-22 60 14 100-10v46H0Z" fill="#8f5a35"/><circle cx="26" cy="34" r="9" fill="#fff1cf"/>`],
  peaks: ['0 0 100 112', `
    <rect width="100" height="112" fill="url(#peaks)"/><path d="M0 78 32 34l20 26 16-18 32 40v30H0Z" fill="#4d6a94"/>
    <path d="M32 34 20 51l8-3 5 6 6-5 6 2ZM68 42l-9 11 7-1 5 5 7-2Z" fill="#f4f8ff"/><path d="M0 92 38 74l28 16 34-12v34H0Z" fill="#26385a"/>`],
  portrait: ['0 0 180 84', `
    <rect width="180" height="84" fill="#171a24"/><rect width="180" height="84" fill="url(#key)"/>
    <path d="M56 84c2-19 16-25 34-25s32 6 34 25Z" fill="url(#lit)"/><ellipse cx="90" cy="37" rx="17" ry="21" fill="url(#lit)"/>`],
};

const GRADIENTS = `
  <linearGradient id="sunset" x1="0" y1="0" x2="0" y2="1"><stop stop-color="#5a3a72"/><stop offset=".5" stop-color="#e0605e"/><stop offset="1" stop-color="#ffb066"/></linearGradient>
  <linearGradient id="forest" x1="0" y1="0" x2="0" y2="1"><stop stop-color="#cfe3d4"/><stop offset="1" stop-color="#6f9e88"/></linearGradient>
  <linearGradient id="sea" x1="0" y1="0" x2="0" y2="1"><stop stop-color="#7cc3dc"/><stop offset="1" stop-color="#d9eef0"/></linearGradient>
  <linearGradient id="dunes" x1="0" y1="0" x2="0" y2="1"><stop stop-color="#8fb8cf"/><stop offset="1" stop-color="#f3d9a8"/></linearGradient>
  <linearGradient id="peaks" x1="0" y1="0" x2="0" y2="1"><stop stop-color="#6f8fc4"/><stop offset="1" stop-color="#f0c7c2"/></linearGradient>
  <radialGradient id="key" cx=".2" cy=".4" r=".55"><stop stop-color="#ffb35c" stop-opacity=".6"/><stop offset="1" stop-color="#ffb35c" stop-opacity="0"/></radialGradient>
  <linearGradient id="lit"><stop stop-color="#ffcf94"/><stop offset=".45" stop-color="#b06a4c"/><stop offset="1" stop-color="#2a2230"/></linearGradient>`;

const photo = (name, x, y, w, h) => {
  const [box, art] = PHOTOS[name];
  return `<svg x="${x}" y="${y}" width="${w}" height="${h}" viewBox="${box}" preserveAspectRatio="xMidYMid slice">${art}</svg>`;
};

const lines = (x, y, widths, gap) => widths.map((w, i) => `<rect x="${x}" y="${y + i * gap}" width="${w}" height="${gap * 0.38}" rx="${gap * 0.19}"/>`).join('');

/* ---------- documents: drop, read, keep ---------- */

const DOCUMENT_TEXT = ['The warm key light comes from the left', 'and a soft fill lifts the shadows, so', 'the eyes stay easy to read.'];

const documentsScene = () => `
<svg class="stage" viewBox="0 0 560 246" aria-hidden="true">
  <defs>${GRADIENTS}
    <pattern id="dots" width="14" height="14" patternUnits="userSpaceOnUse"><circle cx="7" cy="7" r=".9" class="dot"/></pattern>
  </defs>
  <rect class="board" width="560" height="262"/><rect width="560" height="262" fill="url(#dots)"/>

  ${photo('sunset', 20, 20, 92, 62)}${photo('forest', 20, 94, 92, 132)}${photo('sea', 124, 164, 178, 62)}
  ${photo('street', 326, 20, 112, 84)}${photo('dunes', 450, 20, 90, 150)}${photo('peaks', 326, 116, 112, 110)}

  <g class="card ends">
    <rect x="124" y="20" width="84" height="132" fill="#fff"/>
    <rect x="133" y="31" width="38" height="5" rx="2.5" fill="#22262f"/><g fill="#a9b0bd">${lines(133, 43, [64, 60, 48], 7)}</g>
    ${photo('portrait', 133, 70, 66, 40)}<g fill="#a9b0bd">${lines(133, 117, [64, 42], 7)}</g>
    <rect x="124" y="134" width="84" height="18" fill="#1b1e25"/>
    <rect x="129" y="138" width="19" height="10" rx="2.5" fill="#d9434a"/><text x="138.5" y="145.6" class="chip">PDF</text>
    <text x="152" y="145.8" class="name">Lighting brief</text>
  </g>

  <g class="note ends"><rect x="218" y="20" width="84" height="50" rx="3"/>
    <text x="225" y="35">The warm key light</text><text x="225" y="47">comes from the left</text><text x="225" y="59">and a soft fill…</text></g>
  <g class="kept ends">${photo('portrait', 218, 80, 84, 72)}<rect x="218" y="80" width="84" height="72"/></g>

  <g class="reader">
    <rect class="panel" x="314" width="246" height="262"/><path class="edge" d="M314 0v262"/>
    <rect class="bar" x="314.5" width="246" height="27"/><path class="edge" d="M314 27h246"/>
    <text x="325" y="17.4" class="title">Lighting brief.pdf</text>
    <g class="clipbtn"><rect x="468" y="5" width="62" height="17" rx="5"/><path d="M475 11.5V9.8h1.8M481.2 9.8h1.8v1.7M483 15.5v1.7h-1.8M476.8 17.2H475v-1.7"/><text x="487" y="16.8">Clip area</text></g>
    <path class="x" d="m542 10.5 6 6m0-6-6 6"/>
    <rect x="327" y="38" width="220" height="230" fill="#fff"/>
    <text x="343" y="62" class="heading">Lighting brief</text>
    <g class="picks"><rect x="341" y="71" width="164" height="12"/><rect x="341" y="84" width="152" height="12"/><rect x="341" y="97" width="112" height="12"/></g>
    ${DOCUMENT_TEXT.map((line, i) => `<text x="343" y="${80 + i * 13}" class="body">${line}</text>`).join('')}
    ${photo('portrait', 343, 124, 188, 88)}
    <g fill="#c3c9d3">${lines(343, 226, [184, 172, 150], 11)}</g>
    <rect class="clip" x="341" y="122" width="192" height="92" rx="1"/>
    <g class="add"><rect x="438" y="114" width="74" height="20" rx="6"/><text x="475" y="127.4">Add to board</text></g>
  </g>

  <g class="cursor"><circle class="tap" r="9"/><path d="M0 0v14.5l3.9-3.6 2.5 5.7 2.5-1.1-2.5-5.6h5.2Z"/></g>
</svg>
<ol class="steps"><li>Drop in a document</li><li>Read it beside your board</li><li>Keep the parts you need</li></ol>`;

/* One 13 second loop. Every rule below that names a keyframe also states where
   its element rests, which is the scene's last frame. */
const DOCUMENTS_CSS = `
.card{ animation-name:card } .reader{ animation-name:reader } .cursor{ animation-name:cursor; opacity:0 } .tap{ animation-name:tap; opacity:0 }
.note,.kept{ transform-box:fill-box; transform-origin:0 0 } .note{ animation-name:note } .kept{ animation-name:kept }
.picks rect{ fill:#3c82f0; opacity:.26; transform-box:fill-box; transform-origin:0 0 }
.picks rect:nth-child(1){ animation-name:pick1 } .picks rect:nth-child(2){ animation-name:pick2 } .picks rect:nth-child(3){ animation-name:pick3 }
.add{ animation-name:add; opacity:0; transform-box:fill-box; transform-origin:50% 0 }
.clip{ animation-name:clip; fill:rgba(47,124,246,.16); stroke:#2f7cf6; stroke-width:1.6; transform-box:fill-box; transform-origin:0 0 }
.clipbtn rect{ animation-name:clipbtn; fill:var(--acc,#6ea8ff) } .clipbtn text{ animation-name:clipink } .clipbtn path{ animation-name:clipline }
.steps li:nth-child(1){ animation-name:step1 } .steps li:nth-child(2){ animation-name:step2 } .steps li:nth-child(3){ animation-name:step3 }

@keyframes card{ 0%{ opacity:0; transform:translate(150px,96px) rotate(3deg) } 2%{ opacity:1; transform:translate(150px,96px) rotate(3deg) }
  11%{ transform:translate(4px,3px) rotate(1deg) } 13%,96%{ opacity:1; transform:none } 99%,100%{ opacity:0; transform:none } }
@keyframes reader{ 0%,21%{ transform:translateX(250px) } 26%,95%{ transform:none } 99%,100%{ transform:translateX(250px) } }
@keyframes cursor{ 0%{ opacity:0; transform:translate(312px,176px) } 2%{ opacity:1; transform:translate(312px,176px) } 11%,21%{ transform:translate(166px,83px) }
  29%,31%{ transform:translate(343px,78px) } 38%{ transform:translate(452px,104px) } 42%,46%{ transform:translate(474px,126px) }
  50%,51%{ transform:translate(498px,15px) } 55%,56%{ transform:translate(341px,122px) } 63%,64%{ opacity:1; transform:translate(533px,214px) } 69%,100%{ opacity:0; transform:translate(505px,240px) } }
@keyframes tap{ 0%,17%{ opacity:0; transform:scale(.3) } 17.5%{ opacity:.9; transform:scale(.4) } 19%{ opacity:0; transform:scale(1.2) } 19.5%{ opacity:.9; transform:scale(.4) } 21.5%,43%{ opacity:0; transform:scale(1.3) }
  43.5%{ opacity:.9; transform:scale(.4) } 46%,50%{ opacity:0; transform:scale(1.3) } 50.5%{ opacity:.9; transform:scale(.4) } 53%,100%{ opacity:0; transform:scale(1.3) } }
@keyframes pick1{ 0%,31%{ transform:scaleX(0); opacity:.26 } 33.5%,45%{ transform:none; opacity:.26 } 48%,100%{ transform:none; opacity:0 } }
@keyframes pick2{ 0%,33.5%{ transform:scaleX(0); opacity:.26 } 36%,45%{ transform:none; opacity:.26 } 48%,100%{ transform:none; opacity:0 } }
@keyframes pick3{ 0%,36%{ transform:scaleX(0); opacity:.26 } 38%,45%{ transform:none; opacity:.26 } 48%,100%{ transform:none; opacity:0 } }
@keyframes add{ 0%,38.5%{ opacity:0; transform:translateY(-4px) scale(.9) } 40.5%,43.5%{ opacity:1; transform:none } 44.5%{ opacity:1; transform:scale(.95) } 46.5%,100%{ opacity:0; transform:none } }
@keyframes note{ 0%,45%{ opacity:0; transform:translate(40px,14px) scale(.8) } 49%,96%{ opacity:1; transform:none } 99%,100%{ opacity:0; transform:none } }
@keyframes clipbtn{ 0%,50.5%{ opacity:0 } 51.5%,65%{ opacity:1 } 67%,100%{ opacity:0 } }
@keyframes clipink{ 0%,50.5%{ fill:var(--mut) } 51.5%,65%{ fill:var(--acc-contrast) } 67%,100%{ fill:var(--mut) } }
@keyframes clipline{ 0%,50.5%{ stroke:var(--mut) } 51.5%,65%{ stroke:var(--acc-contrast) } 67%,100%{ stroke:var(--mut) } }
@keyframes clip{ 0%,55.9%{ opacity:0; transform:scale(0) } 56%{ opacity:1; transform:scale(0) } 63%,65%{ opacity:1; transform:none } 68%,100%{ opacity:0; transform:none } }
@keyframes kept{ 0%,65%{ opacity:0; transform:translate(46px,18px) scale(.8) } 69%,96%{ opacity:1; transform:none } 99%,100%{ opacity:0; transform:none } }
@keyframes step1{ 0%,21%{ color:var(--on); --n:var(--on-n) } 23%,100%{ color:var(--off); --n:var(--off-n) } }
@keyframes step2{ 0%,21%{ color:var(--off); --n:var(--off-n) } 23%,45%{ color:var(--on); --n:var(--on-n) } 47%,100%{ color:var(--off); --n:var(--off-n) } }
@keyframes step3{ 0%,45%{ color:var(--off); --n:var(--off-n) } 47%,97%{ color:var(--on); --n:var(--on-n) } 99%,100%{ color:var(--off); --n:var(--off-n) } }
`;

/* ---------- storyboard: pick, lay out, write ---------- */

/* Each picture's place on the board, then what its shot says. */
const SHOTS = [
  ['sunset', 18, 18, 'Wide, push in', '5 s', 'The sun slips away.'],
  ['street', 106, 18, 'Low, locked off', '3 s', 'Neon flickers on.'],
  ['sea', 18, 90, 'Drone', '4 s', 'The tide turns.'],
  ['forest', 106, 90, 'Handheld', '3 s', 'Fog between the pines.'],
  ['peaks', 18, 162, 'Wide, slow pan', '4 s', 'First snow on the ridge.'],
  ['dunes', 106, 162, 'Extreme wide', '5 s', 'Nothing for miles.'],
];
const SHOT_ICON = 'M3 5h8v6H3zM13 5h8v6h-8zM3 14.5h8M13 14.5h8M3 18h5M13 18h5';

const storyboardShot = ([name, fromX, fromY, camera, seconds, action], i) => {
  const x = 218 + (i % 3) * 109;
  const y = 42 + Math.floor(i / 3) * 92;
  return `<g style="--i:${i}">
    <g transform="translate(${x} ${y})"><g class="fly ends" style="--dx:${fromX - x}px;--dy:${fromY - y}px">${photo(name, 0, 0, 100, 56)}</g></g>
    <g class="cap ends"><text x="${x}" y="${y + 67}" class="num">${i + 1}</text><text x="${x + 8}" y="${y + 67}" class="cam">${camera}</text><text x="${x + 100}" y="${y + 67}" class="cam sec">${seconds}</text></g>
    <text x="${x}" y="${y + 77.5}" class="act ends${i ? '' : ' typed'}">${action}</text></g>`;
};

const storyboardScene = () => `
<svg class="stage" viewBox="0 0 560 246" aria-hidden="true">
  <defs>${GRADIENTS}
    <pattern id="dots" width="14" height="14" patternUnits="userSpaceOnUse"><circle cx="7" cy="7" r=".9" class="dot"/></pattern>
  </defs>
  <rect class="board" width="560" height="246"/><rect width="560" height="246" fill="url(#dots)"/>

  ${SHOTS.map(([name, x, y]) => photo(name, x, y, 82, 64)).join('')}
  <g class="sel">${SHOTS.map(([, x, y]) => `<rect x="${x}" y="${y}" width="82" height="64"/>`).join('')}</g>
  <rect class="marquee" x="8" y="8" width="192" height="230"/>

  <g class="selbar"><rect class="pill" x="226" y="18" width="190" height="28" rx="9"/><text x="237" y="35.2" class="count">6 images</text>
    <rect class="btn" x="282" y="22" width="80" height="20" rx="6"/><path transform="translate(288 25.5) scale(.55)" d="${SHOT_ICON}"/><text x="305" y="35.2" class="label">Storyboard</text>
    <path class="more" d="M374 28h8v8h-8zM392 28h8v8h-8z"/></g>

  <g class="sb ends"><rect x="208" y="17" width="338" height="212" rx="7"/>
    <text x="218" y="33" class="title">Last light</text><text x="536" y="33" class="cam sec">6 shots, 0:24</text></g>
  ${SHOTS.map(storyboardShot).join('')}
  <rect class="open" x="215.5" y="39.5" width="105" height="84" rx="3"/>

  <g class="cursor"><circle class="tap" r="9"/><path d="M0 0v14.5l3.9-3.6 2.5 5.7 2.5-1.1-2.5-5.6h5.2Z"/></g>
</svg>
<ol class="steps"><li>Select your images</li><li>Each one becomes a shot</li><li>Write what happens</li></ol>`;

const STORYBOARD_CSS = `
.sel{ animation-name:sel; opacity:0 } .sel rect{ fill:none; stroke:var(--acc,#6ea8ff); stroke-width:2 }
.marquee{ animation-name:marquee; opacity:0; fill:color-mix(in srgb,var(--acc,#6ea8ff) 14%,transparent); stroke:var(--acc,#6ea8ff); transform-box:fill-box; transform-origin:0 0 }
.selbar{ animation-name:selbar; opacity:0 } .pill{ fill:var(--surface-1,#191d21); stroke:var(--line-strong,rgba(255,255,255,.18)) }
.selbar text{ font-size:8.6px; fill:var(--txt,#f3f5f7) } .selbar .count{ font-weight:600 } .selbar path{ fill:none; stroke:var(--txt,#f3f5f7); stroke-width:1.9 } .selbar .more{ stroke:var(--dim,#8a93a3); stroke-width:1.1 }
.btn{ animation-name:btn; fill:var(--acc,#6ea8ff); opacity:0 }
.sb{ animation-name:sb; transform-box:fill-box; transform-origin:50% 30%; filter:drop-shadow(0 4px 10px rgba(0,0,0,.35)) }
.sb rect{ fill:var(--surface-2,#20262b); stroke:var(--acc,#6ea8ff); stroke-width:1.5 } .sb .title{ font-size:10px }
.fly,.cap,.act{ animation-fill-mode:both; animation-delay:calc(var(--i)*90ms) } .fly{ animation-name:fly } .cap{ animation-name:cap } .act{ animation-name:act }
.num{ fill:var(--txt,#f3f5f7); font-size:7.6px; font-weight:700 } .cam{ fill:var(--mut,#b4bbc2); font-size:7.2px } .sec{ text-anchor:end } .act{ fill:var(--txt,#f3f5f7); font-size:7.8px }
.typed{ animation-name:typed; animation-timing-function:linear }
.open{ animation-name:open; opacity:0; fill:none; stroke:var(--acc,#6ea8ff); stroke-width:1.4 }
.cursor{ animation-name:sbcursor; opacity:0 } .tap{ animation-name:sbtap; opacity:0 }
.steps li:nth-child(1){ animation-name:sbstep1 } .steps li:nth-child(2){ animation-name:sbstep2 } .steps li:nth-child(3){ animation-name:sbstep3 }

@keyframes sbcursor{ 0%{ opacity:0; transform:translate(8px,8px) } 2%,4%{ opacity:1; transform:translate(8px,8px) } 13%,16%{ transform:translate(200px,238px) }
  22%,27%{ transform:translate(322px,33px) } 43%,57%{ opacity:1; transform:translate(300px,121px) } 62%,100%{ opacity:0; transform:translate(318px,150px) } }
@keyframes sbtap{ 0%,23%{ opacity:0; transform:scale(.3) } 23.5%{ opacity:.9; transform:scale(.4) } 26%,45%{ opacity:0; transform:scale(1.3) } 45.5%{ opacity:.9; transform:scale(.4) } 48%,100%{ opacity:0; transform:scale(1.3) } }
@keyframes marquee{ 0%,3.9%{ opacity:0; transform:scale(0) } 4%{ opacity:1; transform:scale(0) } 13%,15%{ opacity:1; transform:none } 16.5%,100%{ opacity:0; transform:none } }
@keyframes sel{ 0%,9%{ opacity:0 } 12.5%,28%{ opacity:1 } 32%,100%{ opacity:0 } }
@keyframes selbar{ 0%,14%{ opacity:0; transform:translateY(-6px) } 17.5%,25%{ opacity:1; transform:none } 27.5%,100%{ opacity:0; transform:none } }
@keyframes btn{ 0%,21%{ opacity:0 } 22.5%,100%{ opacity:.32 } }
@keyframes sb{ 0%,25.5%{ opacity:0; transform:scale(.96) } 29%,96%{ opacity:1; transform:none } 99%,100%{ opacity:0; transform:none } }
@keyframes fly{ 0%,26%{ opacity:0; transform:translate(var(--dx),var(--dy)) scale(.82) } 27%{ opacity:1; transform:translate(var(--dx),var(--dy)) scale(.82) } 35%,95%{ opacity:1; transform:none } 98%,100%{ opacity:0; transform:none } }
@keyframes cap{ 0%,35%{ opacity:0 } 39%,95%{ opacity:1 } 98%,100%{ opacity:0 } }
@keyframes open{ 0%,45.5%{ opacity:0 } 46.5%,58%{ opacity:1 } 61%,100%{ opacity:0 } }
@keyframes typed{ 0%,47%{ opacity:1; clip-path:inset(-2px 100% -2px 0) } 56%,95%{ opacity:1; clip-path:inset(-2px 0 -2px 0) } 98%,100%{ opacity:0; clip-path:inset(-2px 0 -2px 0) } }
@keyframes act{ 0%,60%{ opacity:0 } 64%,95%{ opacity:1 } 98%,100%{ opacity:0 } }
@keyframes sbstep1{ 0%,17%{ color:var(--on); --n:var(--on-n) } 19%,100%{ color:var(--off); --n:var(--off-n) } }
@keyframes sbstep2{ 0%,17%{ color:var(--off); --n:var(--off-n) } 19%,43%{ color:var(--on); --n:var(--on-n) } 45%,100%{ color:var(--off); --n:var(--off-n) } }
@keyframes sbstep3{ 0%,43%{ color:var(--off); --n:var(--off-n) } 45%,97%{ color:var(--on); --n:var(--on-n) } 99%,100%{ color:var(--off); --n:var(--off-n) } }
`;

const BASE_CSS = `
:host{ display:block; --on:var(--txt,#f3f5f7); --off:var(--dim,#8a93a3); --on-n:1; --off-n:.35 }
.stage{ display:block; width:100%; height:auto; border-radius:11px; border:1px solid var(--line-strong,rgba(255,255,255,.16)); box-sizing:border-box }
.stage *, .steps li{ animation-duration:13s; animation-iteration-count:infinite; animation-timing-function:cubic-bezier(.4,0,.2,1) }
.board{ fill:var(--workspace,#141a24) } .dot{ fill:var(--grid-dot,rgba(255,255,255,.14)) }
text{ font-family:"Segoe UI Variable Text","Segoe UI",system-ui,sans-serif }
.card,.note,.kept{ filter:drop-shadow(0 3px 7px rgba(0,0,0,.35)) }
.chip{ fill:#fff; font-size:6.4px; font-weight:700; text-anchor:middle } .name{ fill:#eef1f6; font-size:7.2px; font-weight:600 }
.note rect{ fill:#15161c; opacity:.9 } .note text{ fill:#f0f2f6; font-size:8.2px }
.kept > rect{ fill:none; stroke:var(--acc,#6ea8ff); stroke-width:1.5 }
.panel{ fill:var(--void,#0d0f11) } .bar{ fill:var(--surface-1,#191d21) } .edge{ stroke:var(--line-strong,rgba(255,255,255,.18)); fill:none }
.title{ fill:var(--txt,#f3f5f7); font-size:9px; font-weight:600 } .x{ stroke:var(--mut,#b4bbc2); stroke-width:1.3; stroke-linecap:round }
.clipbtn rect{ opacity:0 } .clipbtn path{ fill:none; stroke:var(--mut,#b4bbc2); stroke-width:1.2 } .clipbtn text{ fill:var(--mut,#b4bbc2); font-size:7.6px }
.heading{ fill:#14161b; font-size:14px; font-weight:700 } .body{ fill:#2c313b; font-size:8.9px }
.add rect{ fill:var(--acc,#6ea8ff) } .add text{ fill:var(--acc-contrast,#0b141c); font-size:9px; font-weight:650; text-anchor:middle }
.cursor path{ fill:#fff; stroke:#11141a; stroke-width:1.2; stroke-linejoin:round } .tap{ fill:none; stroke:var(--acc,#6ea8ff); stroke-width:2 }
.steps{ display:grid; grid-template-columns:repeat(3,auto); justify-content:space-between; gap:12px; margin:10px 2px 0; padding:0; list-style:none; counter-reset:s; font-size:11.5px; line-height:1.35 }
.steps li{ display:flex; gap:7px; align-items:center; counter-increment:s; color:var(--on); --n:1 }
.steps li::before{
  content:counter(s); flex:none; width:17px; height:17px; border-radius:50%; font-size:10px; font-weight:700; line-height:17px; text-align:center;
  background:var(--acc,#6ea8ff); color:var(--acc-contrast,#0b141c); opacity:var(--n);
}
@media (prefers-reduced-motion:reduce){ .stage *, .steps li{ animation:none !important } }
`;

const VISUALS = {
  documents: { scene: documentsScene, css: DOCUMENTS_CSS, label: 'A PDF dropped on a board, read beside it, with its text and a picture added to the board' },
  storyboard: { scene: storyboardScene, css: STORYBOARD_CSS, label: 'Six images selected on a board, laid out as a storyboard of six shots, with a line written under each' },
};

/** The ids a release note's `visual` may name. */
export const WHATS_NEW_VISUALS = Object.keys(VISUALS);

/** The picture for a release note, or null when it names none this version has. */
export function createWhatsNewVisual(id) {
  const visual = Object.hasOwn(VISUALS, id) ? VISUALS[id] : null;
  if (!visual) return null;
  const host = document.createElement('div');
  host.className = 'wn-visual';
  host.setAttribute('role', 'img');
  host.setAttribute('aria-label', visual.label);
  host.attachShadow({ mode: 'open' }).innerHTML = `<style>${BASE_CSS}${visual.css}</style>${visual.scene()}`;
  return host;
}
