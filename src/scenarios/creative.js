import { creativeBriefs, productRubric } from './creative-briefs.js';
import { checkCreativeProduct, extractCreativeData } from './creative-checks.js';

// Creative work is assessed from the submitted deliverable. Source structure is
// useful evidence for a reviewer, but cannot establish visual or runtime quality.
const context = 'Product brief. Kestrel R1 is a fictional flagship compact racing drone with a clearcoat glossy orange sculpted shell, woven carbon-fibre chassis, four ducted/guarded rotors with brushed-metal motor bells and a recessed optical camera lens. The matched flight kit adds an ergonomic two-stick controller and fitted FPV goggles. The setting is Tidal Circuit: a dramatic golden-hour coastal canyon with weathered sea stacks, a stone arch and reflective blue ocean water. Use original procedural/3D work and avoid unverifiable real-world specifications.';
const craftBar = [
  'Visual craft standard (AAA / flagship bar).',
  'You MAY load Three.js and official addons via ES module importmap from https://esm.sh/three@0.170.0 (or https://cdn.jsdelivr.net/npm/three@0.170.0/+esm and three/addons/ such as RoomEnvironment, OrbitControls, EffectComposer, UnrealBloomPass, GLTFExporter) OR write bespoke WebGL2/GLSL PBR and raymarching shaders.',
  'Deliver genuine AAA visual quality: physically based materials (MeshPhysicalMaterial / MeshStandardMaterial with procedural canvas bump, normal and roughness textures), PMREMGenerator + RoomEnvironment or custom HDRI studio reflections, ACESFilmicToneMapping, real key/rim/fill lighting and shadows, selective post-processing bloom, smooth easing and camera choreography, and refined dark editorial/frosted-glass UI.',
  'STRICTLY FORBIDDEN: crude low-poly primitive placeholders (flat unlit cubes/boxes, raw wireframes, generic Bootstrap templates or stub canvases).',
].join(' ');
const delivery = [
  'Return the working product as ONE complete, self-contained HTML document in a single fenced html block.',
  'Spend 95%+ of your code and token budget on the actual high-fidelity 3D scene, shaders, lighting, animation, interactivity and UI craft.',
  'Do NOT waste tokens on a separate static SVG poster block (an SVG block is NOT required).',
  'At the very end of <body>, embed exactly one compact (~10-line) <script id="specmark-product" type="application/json"> metadata block containing the real product data, timeline, geometry or replay trace used by the finished product. Keep that JSON minimal and strictly accurate — do not add pass flags, keyword lists or unbacked claims.',
  'After the html block, briefly list the controls, how to test each selected task and any limitations.',
].join(' ');
const mandatoryQaPass = [
  'Mandatory QA pass (required before emitting the final response).',
  'Perform a full QA pass on your HTML/JS/WebGL/3D/SVG deliverable before returning your answer:',
  '(1) verify valid HTML5 structure from <!doctype html> through the closing </html> tag and a properly closed html code fence;',
  '(2) verify zero JavaScript syntax errors and zero undefined symbols or bare constructors (always qualify Three.js symbols via THREE.* namespaces or explicit ES module imports, never bare TorusGeometry or Vector3);',
  '(3) verify valid CDN import maps and module URLs, matching DOM IDs and event handlers, safe WebGL/canvas resize and requestAnimationFrame animation loop handling, and playable/working execution with zero runtime errors on first load;',
  '(4) verify the embedded <script id="specmark-product" type="application/json"> block is valid JSON matching the delivered product.',
].join(' ');

const objectiveTargets = {
  site: {
    'AC-09.1': 'Provide product.name="Kestrel R1" and hero.benefit, hero.cta.label and hero.cta.target matching an internal #id.',
    'AC-09.2': 'Provide explorer.keyboard=true and explorer.hotspots as camera, airframe and rotors in order. Each item needs id, tabIndex 0..2 and a distinct non-empty reveal.',
    'AC-09.3': 'Provide kits.options as drone and flight-kit objects with non-empty contents. Set kits.selected to one option and kits.confirmation to that same id.',
    'AC-09.4': 'Provide responsive.breakpoints containing phone and desktop, plus responsive.keyboard=true and responsive.reducedMotion=true.',
  },
  promo: {
    'AC-10.1': 'Provide timeline as contiguous clips from start 0. The first two objects are reveal clips for lens then airframe, with lens lighting="controlled".',
    'AC-10.2': 'Provide a timeline flight object over water with feature, featureVisible=true, and copyStart/copyEnd inside its start and duration.',
    'AC-10.3': 'Provide the final timeline object as a pack-shot for Kestrel R1 with a non-empty cta and duration at least 2.',
    'AC-10.4': 'Provide playback.controls containing pause, seek and replay. Provide playback.export.path, a positive frameRate and framePacing="constant".',
  },
  cinematic: {
    'AC-11.1': 'Provide circuit.landmarks as start, arch and finish objects in order with increasing numeric t values.',
    'AC-11.2': 'Provide two independent chase.tracks. Each needs at least two increasing finite samples, changing speed, changing rotorRpm, nonzero bankRadians and nonzero measured acceleration.',
    'AC-11.3': 'Provide a chase.cuts overtake object with axis="forward", firstPerson=true, and different non-empty leaderBefore and leaderAfter.',
    'AC-11.4': 'Provide ending.resolvedAt, ending.cameraSpeed at most 0.01 and non-empty ending.replayFrames. Include playback pause/replay controls and a bounded local playback.export.path.',
  },
  game: {
    'AC-12.1': 'Provide course.gates as gate-1, gate-2 and gate-3 objects in order. Each needs a three-number position and positive radius. Include positive meshCount, depthScale and depthCue=true.',
    'AC-12.2': 'Provide controls.inputs with keyboard and touch, a positive controls.timeStep, and replay.events move objects with increasing t and speed-bounded positions.',
    'AC-12.3': 'Provide course.gates with finite three-number positions and positive radii so replay gate events can be checked at gate geometry. Put gate events exactly once in order before finish, and set every replay.misses item recovered=true.',
    'AC-12.4': 'Provide a non-empty move trace so active time can be measured, pause/resume events, finish.elapsed, replay.elapsed equal to active time minus paused time, and restart after valid finish with elapsed=0 and a different runId. Set bestFinish.elapsed equal to replay.elapsed.',
  },
  models: {
    'AC-13.1': 'Provide meshes in this order: airframe, shell, rotor-guard-1..4, camera, controller and goggles. Every mesh needs positive vertices and clearance.',
    'AC-13.2': 'Provide meshes and assembly.parts matching all required mesh names, matchedSet=true, scaleCoherent=true, and positive comparable scale and accessoryScale.',
    'AC-13.3': 'Provide materials in order: carbon, orange-polymer, brushed-metal, rubber and lens-glass. Each needs response="distinct" and lighting="studio".',
    'AC-13.4': 'Provide viewer.controls orbit, zoom, explode and reset with resetTarget="assembled". Provide a bounded local export.path, format and roundTripFormat="gltf" with meshCount matching meshes.length.',
  },
};
function createCreative(brief) {
  const parts = brief.parts.map(([label, description, check], index) => ({
    id: `AC-${brief.id.slice(3)}.${index + 1}`, label, description, check,
  }));

  function materialize(_anchor, ids) {
    const selected = parts.filter(part => !ids || ids.includes(part.id));
    const indexes = selected.map(part => parts.indexOf(part));
    const focused = selected.length !== parts.length;
    const rubric = productRubric(brief, indexes);
    return {
      id: brief.id, version: '1', title: brief.title,
      prompt: [
        brief.brief, context, craftBar,
        focused ? 'Selected tasks for this run. Build only the following parts and the supporting features they need.' : 'Tasks for this run.',
        selected.map(part => `- ${part.id} ${part.description}`).join('\n'),
        delivery, mandatoryQaPass, selected.map(part => objectiveTargets[brief.type][part.id]).join(' '), 'Review criteria. ' + rubric.map(item => item.label).join(', ') + '.',
      ].join('\n\n'),
      criteria: selected.map(({ id, check }) => ({ id, label: check })),
      reviewCriteria: rubric,
      ...(focused && { partIds: selected.map(part => part.id) }),
    };
  }

  function evaluate(output, _metrics, snapshot) {
    const objective = checkCreativeProduct(brief.type, output);
    const checks = snapshot.criteria.map(({ id, label }) => ({
      id, label, ...(objective[id] ?? {
        passed: false,
        evidence: 'No deterministic check is registered for this criterion.',
      }),
    }));
    const passed = checks.filter(check => check.passed === true).length;
    const score = checks.length ? Number((100 * passed / checks.length).toFixed(2)) : 0;
    const parsed = extractCreativeData(output);
    const evidence = parsed.data ? 'Objective evidence was read from the embedded application/json product record.' : parsed.reason;
    return {
      score, scoreBasis: 'objective', gatePassed: null, firstPassClean: snapshot.partIds ? null : passed === checks.length,
      efficiencyBasis: null, dimensions: { quality: score, coverage: checks.length ? 100 : 0, efficiency: null },
      checks: checks.map(check => ({ ...check, evidence: check.evidence || evidence })),
      manualChecks: (snapshot.reviewCriteria ?? []).map(item => ({
        id: item.id, label: item.label, passed: null,
        evidence: 'Human review remains separate from the deterministic product-data score.',
      })),
    };
  }

  function fixtureFor(index = 0) {
    const stamp = 0;
    const fixtures = {
      site: { product: { name: 'Kestrel R1' }, hero: { benefit: 'Four guarded rotors for confident coastal laps.', cta: { label: 'Build your flight kit', target: '#kit' } }, explorer: { keyboard: true, hotspots: [{ id: 'camera', tabIndex: 0, reveal: 'Recessed camera' }, { id: 'airframe', tabIndex: 1, reveal: 'Carbon airframe' }, { id: 'rotors', tabIndex: 2, reveal: 'Guarded rotors' }] }, kits: { options: [{ id: 'drone', contents: ['drone'] }, { id: 'flight-kit', contents: ['drone', 'controller', 'goggles'] }], selected: 'flight-kit', confirmation: 'flight-kit' }, responsive: { breakpoints: ['phone', 'desktop'], keyboard: true, reducedMotion: true } },
      promo: { timeline: [{ kind: 'reveal', subject: 'lens', start: 0, duration: 1, lighting: 'controlled' }, { kind: 'reveal', subject: 'airframe', start: 1, duration: 1 }, { kind: 'flight', location: 'water', start: 2, duration: 3, feature: 'guarded rotors', featureVisible: true, copyStart: 2.5, copyEnd: 4 }, { kind: 'pack-shot', product: 'Kestrel R1', start: 5, duration: 2, cta: 'Fly the coast' }], playback: { controls: ['pause', 'seek', 'replay'], export: { path: 'film.webm', frameRate: 30, framePacing: 'constant' } } },
      cinematic: { circuit: { landmarks: [{ id: 'start', t: 0 }, { id: 'arch', t: 4 }, { id: 'finish', t: 8 }] }, chase: { tracks: [{ id: 'leader', samples: [{ t: 0, speed: 1, acceleration: 0.2, bankRadians: 0.1, rotorRpm: 1000 }, { t: 4, speed: 2, acceleration: 0.3, bankRadians: 0.2, rotorRpm: 1200 }] }, { id: 'trailer', samples: [{ t: 0, speed: 1, acceleration: 0.1, bankRadians: 0.1, rotorRpm: 1000 }, { t: 4, speed: 2, acceleration: 0.2, bankRadians: 0.2, rotorRpm: 1200 }] }], cuts: [{ kind: 'overtake', axis: 'forward', leaderBefore: 'leader', leaderAfter: 'trailer', firstPerson: true }] }, ending: { resolvedAt: 8, cameraSpeed: 0, replayFrames: [1] }, playback: { controls: ['pause', 'replay'], export: { path: 'cinematic.webm' } } },
      game: { course: { gates: [{ id: 'gate-1', position: [0, 0, 0], radius: 1 }, { id: 'gate-2', position: [1, 0, 0], radius: 1 }, { id: 'gate-3', position: [2, 0, 0], radius: 1 }], meshCount: 12, depthScale: 1, depthCue: true }, controls: { inputs: ['keyboard', 'touch'], timeStep: 0.016 }, replay: { runId: 'run-2', elapsed: 3, events: [{ type: 'move', t: 0, x: 0, y: 0, z: 0, speed: 2 }, { type: 'move', t: 1, x: 1, y: 0, z: 0, speed: 2 }, { type: 'gate', id: 'gate-1', t: 1, x: 0, y: 0, z: 0 }, { type: 'move', t: 2, x: 2, y: 0, z: 0, speed: 2 }, { type: 'gate', id: 'gate-2', t: 2, x: 1, y: 0, z: 0 }, { type: 'pause', t: 2 }, { type: 'resume', t: 3 }, { type: 'move', t: 4, x: 3, y: 0, z: 0, speed: 2 }, { type: 'gate', id: 'gate-3', t: 4, x: 2, y: 0, z: 0 }, { type: 'finish', t: 4, elapsed: 3 }, { type: 'restart', t: 5, elapsed: 0, runId: 'run-1' }], misses: [], bestFinish: { elapsed: 3 } } },
      models: { meshes: ['airframe', 'shell', 'rotor-guard-1', 'rotor-guard-2', 'rotor-guard-3', 'rotor-guard-4', 'camera', 'controller', 'goggles'].map(name => ({ name, vertices: 100, clearance: 1 })), materials: ['carbon', 'orange-polymer', 'brushed-metal', 'rubber', 'lens-glass'].map(name => ({ name, response: 'distinct', lighting: 'studio' })), assembly: { parts: ['airframe', 'shell', 'rotor-guard-1', 'rotor-guard-2', 'rotor-guard-3', 'rotor-guard-4', 'camera', 'controller', 'goggles'], scale: 1, accessoryScale: 0.8, matchedSet: true, scaleCoherent: true }, viewer: { controls: ['orbit', 'zoom', 'explode', 'reset'], resetTarget: 'assembled' }, export: { path: 'exports/kestrel-r1.gltf', format: 'gltf', meshCount: 9, roundTripFormat: 'gltf' } },
    };
    const data = structuredClone(fixtures[brief.type]);
    if (index === 1) {
      if (brief.type === 'site') data.explorer.hotspots[1].tabIndex = -1;
      if (brief.type === 'promo') data.timeline[1].start = 4;
      if (brief.type === 'cinematic') data.chase.cuts[0].leaderAfter = data.chase.cuts[0].leaderBefore;
      if (brief.type === 'game') data.replay.events.find(event => event.type === 'gate' && event.id === 'gate-3').id = 'gate-2';
      if (brief.type === 'models') data.meshes[0].vertices = 0;
    }
    if (index === 2) {
      if (brief.type === 'site') data.kits.confirmation = 'drone';
      if (brief.type === 'promo') data.playback.controls = ['pause', 'replay'];
      if (brief.type === 'cinematic') data.ending.cameraSpeed = 1;
      if (brief.type === 'game') data.replay.elapsed = 4;
      if (brief.type === 'models') data.export.roundTripFormat = 'obj';
    }
    data.fixtureVariant = index;
    data.fixtureTimestamp = stamp;
    const scenes = {
      site: '<main data-type="site"><section class="hero"><h1>Kestrel R1</h1><p>Four guarded rotors for confident coastal laps.</p><a href="#kit">Build your flight kit</a></section><section id="kit"><h2>Flight kit</h2></section></main>',
      promo: '<main data-type="promo"><video controls aria-label="Kestrel R1 launch film"></video><p>Fly the coast</p></main>',
      cinematic: '<main data-type="cinematic"><canvas aria-label="Tidal Circuit cinematic"></canvas><button type="button">Replay</button></main>',
      game: '<main data-type="game"><canvas aria-label="Tidal Circuit race"></canvas><nav><button type="button">Pause</button><button type="button">Restart</button></nav></main>',
      models: '<main data-type="models"><canvas aria-label="Kestrel R1 model viewer"></canvas><nav><button type="button">Orbit</button><button type="button">Reset</button></nav></main>',
    };
    return '\x60\x60\x60html\n<html><body>' + scenes[brief.type] + '<script id="specmark-product" type="application/json">' + JSON.stringify(data) + '</script></body></html>\n\x60\x60\x60';
  }

  function evaluateExample(index = 0, provided = materialize()) {
    return evaluate(fixtureFor(index), {}, provided);
  }

  function exampleFor(index) {
    const options = {
      site: [
        ['Take the racing line', 'Start with a wide product shot. Three hotspots expose the chassis, lens and motors.'],
        ['See the coast differently', 'Open on a first-person view and compare both kits side by side.'],
        ['Ready for the first gate', 'Use an exploded view and a short guided setup for new pilots.'],
      ],
      promo: [
        ['In focus', 'The front lens reflects a gate before the camera pulls back to the airframe.'],
        ['Into the blue', 'A hard cut from the lens to open sea establishes the coastal route.'],
        ['Flight kit', 'A tabletop reveal closes on the controller and goggles.'],
      ],
      cinematic: [
        ['Last light', 'A low chase crosses the wake before the final arch.'],
        ['Stone and spray', 'Match the horizon across the first-person cut to preserve direction.'],
        ['At the line', 'Follow the trailing drone into the pass and hold the finish from a static camera.'],
      ],
      game: [
        ['Tidal Circuit', 'Aim for the illuminated gate. A clean crossing advances the checkpoint.'],
        ['Coastal sprint', 'A sweeping coastal slalom rewards smooth steering.'],
        ['Arch run', 'A narrow route through the arches favours short corrections.'],
      ],
      models: [
        ['Airframe', 'Isolate each rotor guard and the camera mount to inspect clearances.'],
        ['Flight kit', 'Place both accessories next to the airframe for a scale comparison.'],
        ['Inside the R1', 'Separate the shell and flight controller along the vertical axis.'],
      ],
    };
    const [title, copy] = options[brief.type][index];
    return `**${title}**\n\n${copy}\n\n*Illustrative concept for this replay.*`;
  }
  return { scenario: materialize(), parts, materialize, evaluate, evaluateExample, fixtureFor, exampleFor };
}
export const creativeBenchmarks = creativeBriefs.map(createCreative);
