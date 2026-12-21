import { creativeBriefs, productRubric } from './creative-briefs.js';
import { checkCreativeProduct, extractCreativeData } from './creative-checks.js';

// Creative work is assessed from the submitted deliverable. Source structure is
// useful evidence for a reviewer, but cannot establish visual or runtime quality.
const context = 'Product brief. Kestrel R1 is a fictional compact racing drone. It has a glossy orange shell, carbon frame, four guarded rotors and a recessed camera. The flight kit adds a two-stick controller and FPV goggles. The setting is a coastal circuit with stone arches and blue water. Use original work and avoid unverifiable specifications.';
const delivery = 'Return the working product as one complete, offline HTML document in a fenced html block. Embed all styles, scripts and assets. Include a separate static view of the final result in a fenced svg block with an SVG namespace and viewBox. Use only inline vector shapes, paths and text for that view. Embed exactly one script with id="specmark-product" and type="application/json". Its JSON must contain the real product data, timeline, geometry or replay trace used by the finished product. Do not add pass flags, keyword lists or claims without the underlying observations. After the blocks, list the controls, how to test each selected task and any limitations. Distinguish tests actually performed from suggested checks.';

const objectiveTargets = {
  site: 'The JSON target is product.name=Kestrel R1, hotspots [camera, airframe, rotors] with keyboard=true and distinct reveals, kits [drone, flight-kit] with matching contents and confirmation, and phone/desktop breakpoints with keyboard and reducedMotion true.',
  promo: 'The JSON target is a contiguous timeline starting at 0 with lens then airframe reveal, a water flight clip with a visible feature, a final two-second Kestrel R1 pack shot with CTA, and pause/seek/replay plus constant-frame-rate local export.',
  cinematic: 'The JSON target is ordered start/arch/finish landmarks, two timestamped continuous drone tracks with acceleration, banking and rotor motion, a forward-axis first-person leader change, and a resolved settled replayable ending with local export.',
  game: 'The JSON target is a rendered course with gate-1, gate-2 and gate-3, elapsed-time movement samples, keyboard and touch controls, one ordered crossing per gate, recovered misses, pause arithmetic, and a restart that resets elapsed time.',
  models: 'The JSON target names the airframe, shell, four rotor guards, camera, controller and goggles with positive geometry and clearances, five distinct studio materials, viewer controls and a reopening glTF export.',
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
        brief.brief, context,
        focused ? 'Selected tasks for this run. Build only the following parts and the supporting features they need.' : 'Tasks for this run.',
        selected.map(part => `- ${part.id} ${part.description}`).join('\n'),
        delivery, objectiveTargets[brief.type], 'Review criteria. ' + rubric.map(item => item.label).join(', ') + '.',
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
      score, scoreBasis: 'objective', gatePassed: null, firstPassClean: passed === checks.length,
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
      site: { product: { name: 'Kestrel R1' }, hero: { benefit: 'Four guarded rotors for confident coastal laps.', cta: { label: 'Build your flight kit', target: '#kit' } }, explorer: { hotspots: [{ id: 'camera', tabIndex: 0, reveal: 'Recessed camera' }, { id: 'airframe', tabIndex: 1, reveal: 'Carbon airframe' }, { id: 'rotors', tabIndex: 2, reveal: 'Guarded rotors' }] }, kits: { options: [{ id: 'drone', contents: ['drone'] }, { id: 'flight-kit', contents: ['drone', 'controller', 'goggles'] }], selected: 'flight-kit', confirmation: 'flight-kit' }, responsive: { breakpoints: ['phone', 'desktop'], controls: ['keyboard'], motion: 'reduced' } },
      promo: { timeline: [{ kind: 'reveal', subject: 'lens', start: 0, duration: 1, lighting: 'controlled' }, { kind: 'reveal', subject: 'airframe', start: 1, duration: 1 }, { kind: 'flight', location: 'water', start: 2, duration: 3, feature: 'guarded rotors', copyStart: 2.5, copyEnd: 4 }, { kind: 'pack-shot', product: 'Kestrel R1', start: 5, duration: 2, cta: 'Fly the coast' }], playback: { controls: ['pause', 'seek', 'replay'], export: { path: 'film.webm', frameRate: 30, framePacing: 'constant' } } },
      cinematic: { circuit: { landmarks: [{ id: 'start', t: 0 }, { id: 'arch', t: 4 }, { id: 'finish', t: 8 }] }, chase: { tracks: [{ id: 'leader', samples: [{ t: 0, speed: 1, bankRadians: 0.1, rotorRpm: 1000 }, { t: 4, speed: 2, bankRadians: 0.2, rotorRpm: 1200 }] }, { id: 'trailer', samples: [{ t: 0, speed: 1, bankRadians: 0.1, rotorRpm: 1000 }, { t: 4, speed: 2, bankRadians: 0.2, rotorRpm: 1200 }] }], cuts: [{ kind: 'overtake', axis: 'forward', leaderBefore: 'leader', leaderAfter: 'trailer', firstPerson: true }] }, ending: { resolvedAt: 8, cameraSpeed: 0, replayFrames: [1] }, playback: { export: { path: 'cinematic.webm' } } },
      game: { course: { gates: [{ id: 'gate-1', position: [0, 0, 0], radius: 1 }, { id: 'gate-2', position: [1, 0, 0], radius: 1 }, { id: 'gate-3', position: [2, 0, 0], radius: 1 }], meshCount: 12, depthScale: 1 }, controls: { inputs: ['keyboard', 'touch'], timeStep: 0.016 }, replay: { runId: 'run-2', elapsed: 3, events: [{ type: 'move', t: 0, x: 0, y: 0, z: 0, speed: 2 }, { type: 'move', t: 1, x: 1, y: 0, z: 0, speed: 2 }, { type: 'gate', id: 'gate-1', t: 1 }, { type: 'move', t: 2, x: 2, y: 0, z: 0, speed: 2 }, { type: 'gate', id: 'gate-2', t: 2 }, { type: 'pause', t: 2 }, { type: 'resume', t: 3 }, { type: 'move', t: 4, x: 3, y: 0, z: 0, speed: 2 }, { type: 'gate', id: 'gate-3', t: 4 }, { type: 'finish', t: 4, elapsed: 3 }, { type: 'restart', t: 5, elapsed: 0, runId: 'run-1' }], misses: [], bestFinish: { elapsed: 3 } } },
      models: { meshes: ['airframe', 'shell', 'rotor-guard-1', 'rotor-guard-2', 'rotor-guard-3', 'rotor-guard-4', 'camera', 'controller', 'goggles'].map(name => ({ name, vertices: 100, clearance: 1 })), materials: ['carbon', 'orange-polymer', 'brushed-metal', 'rubber', 'lens-glass'].map(name => ({ name, response: 'distinct', lighting: 'studio' })), assembly: { parts: ['airframe', 'shell', 'rotor-guard-1', 'rotor-guard-2', 'rotor-guard-3', 'rotor-guard-4', 'camera', 'controller', 'goggles'], scale: 1 }, viewer: { controls: ['orbit', 'zoom', 'explode', 'reset'], resetTarget: 'assembled' }, export: { format: 'gltf', meshCount: 9, roundTripFormat: 'gltf' } },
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
    return '\x60\x60\x60html\n<html><body><script id="specmark-product" type="application/json">' + JSON.stringify(data) + '</script></body></html>\n\x60\x60\x60';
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
