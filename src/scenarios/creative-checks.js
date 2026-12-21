import { evidence } from './common.js';

const expected = {
  site: {
    hotspots: ['camera', 'airframe', 'rotors'],
    kits: ['drone', 'flight-kit'],
  },
  promo: { reveal: ['lens', 'airframe'] },
  cinematic: { landmarks: ['start', 'arch', 'finish'] },
  game: { gates: ['gate-1', 'gate-2', 'gate-3'] },
  models: {
    meshes: ['airframe', 'shell', 'rotor-guard-1', 'rotor-guard-2', 'rotor-guard-3', 'rotor-guard-4', 'camera', 'controller', 'goggles'],
    materials: ['carbon', 'orange-polymer', 'brushed-metal', 'rubber', 'lens-glass'],
  },
};

function finite(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

function object(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function array(value) {
  return Array.isArray(value) ? value : [];
}

function hasText(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function exactIds(items, ids) {
  return array(items).length === ids.length
    && array(items).every((item, index) => (typeof item === 'string' ? item : item?.id) === ids[index]);
}

function parseProductData(output) {
  const html = /^\x60{3}html[ \t]*\r?\n([\s\S]*?)^\x60{3}[ \t]*(?:\r?\n|$)/im.exec(String(output ?? ''))?.[1];
  if (!html || !/<html\b/i.test(html) || !/<\/html>/i.test(html)) {
    return { data: null, reason: 'Supply one complete fenced html document.' };
  }
  const blocks = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)]
    .filter(([, attrs]) => /\btype\s*=\s*["']application\/json["']/i.test(attrs)
      && /\bid\s*=\s*["']specmark-product["']/i.test(attrs));
  if (blocks.length !== 1) {
    return { data: null, reason: 'Embed exactly one script with id="specmark-product" and type="application/json".' };
  }
  try {
    const data = JSON.parse(blocks[0][2].trim());
    return object(data) ? { data, reason: '' } : { data: null, reason: 'The embedded application/json value must be an object.' };
  } catch {
    return { data: null, reason: 'The embedded application/json block is malformed.' };
  }
}

function outcome(passed, success, failure, covered = true) {
  return evidence(passed, success, failure, covered);
}

function siteChecks(data) {
  const hero = data?.hero;
  const hotspots = array(data?.explorer?.hotspots);
  const kits = array(data?.kits?.options);
  const chosen = data?.kits?.selected;
  const selectedKit = kits.find(item => item?.id === chosen);
  const responsive = data?.responsive;
  return {
    'AC-09.1': outcome(data?.product?.name === 'Kestrel R1' && hasText(hero?.cta?.label)
      && hasText(hero?.cta?.target) && hasText(hero?.benefit),
      'The product hero identifies Kestrel R1 and exposes a working action.',
      'Hero evidence must contain the Kestrel R1 name, a benefit, and a labelled CTA target.'),
    'AC-09.2': outcome(exactIds(hotspots, expected.site.hotspots)
      && hotspots.every(item => Number.isInteger(item.tabIndex) && item.tabIndex >= 0 && hasText(item.reveal)
        && item.reveal !== item.id),
      'Camera, airframe and rotor hotspots have distinct keyboard-reachable reveals.',
      'Provide exactly camera, airframe and rotors with distinct non-empty reveals and keyboard=true.'),
    'AC-09.3': outcome(exactIds(kits, expected.site.kits) && Boolean(selectedKit)
      && kits.every(item => Array.isArray(item.contents) && item.contents.length > 0)
      && (chosen === 'drone' ? selectedKit.contents.includes('drone')
        : selectedKit.contents.includes('drone') && selectedKit.contents.includes('controller')
          && selectedKit.contents.includes('goggles'))
      && data?.kits?.confirmation === chosen,
      'The selected kit, contents and confirmation agree for both product options.',
      'Provide drone and flight-kit options with contents, a valid selection, and matching confirmation.'),
    'AC-09.4': outcome(array(responsive?.breakpoints).includes('phone')
      && array(responsive?.breakpoints).includes('desktop')
      && array(responsive?.controls).includes('keyboard') && responsive?.motion === 'reduced',
      'Phone and desktop breakpoints, keyboard input and reduced motion are declared in the product data.',
      'Provide phone and desktop breakpoints with keyboard=true and reducedMotion=true.'),
  };
}

function clipsAreContiguous(clips) {
  return clips.length > 0 && clips.every((clip, index) => index === 0
    ? clip.start === 0
    : finite(clip.start) && clip.start === clips[index - 1].start + clips[index - 1].duration)
    && clips.every(clip => finite(clip.start) && finite(clip.duration) && clip.duration > 0);
}

function promoChecks(data) {
  const clips = array(data?.timeline);
  const reveal = clips.filter(clip => clip?.kind === 'reveal');
  const flight = clips.find(clip => clip?.kind === 'flight');
  const finish = clips.at(-1);
  return {
    'AC-10.1': outcome(clipsAreContiguous(clips) && reveal.length >= 2
      && reveal[0].subject === 'lens' && reveal[1].subject === 'airframe'
      && reveal[0].lighting === 'controlled',
      'The contiguous timeline opens on a controlled lens reflection and reveals the airframe.',
      'Timeline data must start at zero, remain contiguous, and place lens before airframe in reveal clips.'),
    'AC-10.2': outcome(Boolean(flight) && flight.location === 'water'
      && hasText(flight.feature) && finite(flight.copyStart) && finite(flight.copyEnd)
      && flight.copyStart >= flight.start && flight.copyEnd <= flight.start + flight.duration,
      'The flight clip demonstrates a named benefit over water while that benefit is visible.',
      'Provide a water flight clip with a named feature and featureVisible=true.'),
    'AC-10.3': outcome(Boolean(finish) && finish.kind === 'pack-shot'
      && finish.product === 'Kestrel R1' && hasText(finish.cta) && finish.duration >= 2,
      'The final pack shot names the product, holds for two seconds, and includes a readable CTA.',
      'The final clip must be a two-second-or-longer Kestrel R1 pack shot with a CTA.'),
    'AC-10.4': outcome(['pause', 'seek', 'replay'].every(control => array(data?.playback?.controls).includes(control))
      && hasText(data?.playback?.export?.path) && finite(data?.playback?.export?.frameRate)
      && data.playback.export.frameRate > 0 && data.playback.export.framePacing === 'constant',
      'Playback controls and a local export with a positive constant frame rate are present.',
      'Provide pause, seek and replay controls plus a local constant-frame-rate export.'),
  };
}

function cinematicChecks(data) {
  const landmarks = array(data?.circuit?.landmarks);
  const tracks = array(data?.chase?.tracks);
  const cuts = array(data?.chase?.cuts);
  const overtake = cuts.find(cut => cut?.kind === 'overtake');
  const ending = data?.ending;
  const trackContinuous = tracks.length === 2 && tracks.every(track => array(track.samples).length >= 2
    && track.samples.every((sample, index) => index === 0 || sample.t >= track.samples[index - 1].t));
  return {
    'AC-11.1': outcome(exactIds(landmarks, expected.cinematic.landmarks)
      && landmarks.every(landmark => finite(landmark.t)),
      'Start, arch and finish landmarks have ordered timestamps for the circuit.',
      'Provide exactly start, arch and finish landmarks with numeric timestamps.'),
    'AC-11.2': outcome(trackContinuous && tracks.every(track => track.samples.every(sample =>
      finite(sample.speed) && finite(sample.bankRadians) && finite(sample.rotorRpm))),
      'Both drone tracks contain ordered samples with acceleration, banking and rotor motion.',
      'Provide two continuous tracks with the three observable flight properties.'),
    'AC-11.3': outcome(Boolean(overtake) && overtake.axis === 'forward'
      && hasText(overtake.leaderBefore) && hasText(overtake.leaderAfter)
      && overtake.leaderBefore !== overtake.leaderAfter && overtake.firstPerson === true,
      'The overtake cut preserves the forward axis and records a leader change.',
      'Provide a first-person overtake with forward axis and different leaders before and after.'),
    'AC-11.4': outcome(finite(ending?.resolvedAt) && finite(ending?.cameraSpeed)
      && ending.cameraSpeed <= 0.01 && array(ending?.replayFrames).length > 0
      && hasText(data?.playback?.export?.path),
      'The finish resolves, settles the camera, supports replay, and exports locally.',
      'Provide resolved, settled, replayable ending data and a local export.'),
  };
}

function distance(a, b) {
  return Math.hypot((a.x ?? 0) - (b.x ?? 0), (a.y ?? 0) - (b.y ?? 0), (a.z ?? 0) - (b.z ?? 0));
}

function gameReplay(data) {
  const events = array(data?.replay?.events);
  const moves = events.filter(event => event?.type === 'move');
  const gates = events.filter(event => event?.type === 'gate');
  const pauseAt = events.find(event => event?.type === 'pause');
  const resumeAt = events.find(event => event?.type === 'resume');
  const restartAt = events.find(event => event?.type === 'restart');
  const finish = events.find(event => event?.type === 'finish');
  const movement = moves.length > 0 && moves.every((move, index) => index === 0
    || (finite(move.t) && move.t > moves[index - 1].t && finite(move.speed)
      && distance(move, moves[index - 1]) <= move.speed * (move.t - moves[index - 1].t) + 0.001));
  const gateOrder = gates.map(event => event.id);
  const gateSequence = exactIds(gateOrder, expected.game.gates);
  const noDoubleCount = new Set(gateOrder).size === gateOrder.length;
  const activeDuration = moves.reduce((total, event, index) => {
    if (!finite(event.t) || !finite(moves[index - 1]?.t)) return total;
    return total + Math.max(0, event.t - moves[index - 1].t);
  }, 0);
  const pausedDuration = pauseAt && resumeAt && finite(pauseAt.t) && finite(resumeAt.t)
    ? Math.max(0, resumeAt.t - pauseAt.t) : null;
  const expectedElapsed = finite(data?.replay?.elapsed) && pausedDuration !== null
    ? data.replay.elapsed : null;
  const clock = expectedElapsed !== null && finite(finish?.elapsed)
    && Math.abs(finish.elapsed - expectedElapsed) < 0.001
    && Math.abs(expectedElapsed - (activeDuration - pausedDuration)) < 0.001;
  const restart = Boolean(restartAt) && restartAt.elapsed === 0 && restartAt.runId !== data?.replay?.runId;
  return { movement, gateSequence, noDoubleCount, clock, restart };
}

function gameChecks(data) {
  const replay = gameReplay(data);
  return {
    'AC-12.1': outcome(array(data?.course?.gates).length === expected.game.gates.length
      && exactIds(data?.course?.gates, expected.game.gates)
      && data?.course?.meshCount > 0 && data?.course?.depthScale > 0
      && data.course.gates.every(gate => Array.isArray(gate.position) && gate.position.length === 3
        && gate.position.every(finite) && finite(gate.radius) && gate.radius > 0),
      'The rendered course contains three ordered gates with depth cues.',
      'Provide a rendered course with gate-1, gate-2 and gate-3 in order and depthCue=true.'),
    'AC-12.2': outcome(replay.movement && array(data?.controls?.inputs).includes('keyboard')
      && array(data?.controls?.inputs).includes('touch') && finite(data?.controls?.timeStep)
      && data.controls.timeStep > 0,
      'Keyboard and touch controls are recorded with elapsed-time-consistent movement.',
      'Movement samples must obey speed and elapsed-time bounds with both input modes enabled.'),
    'AC-12.3': outcome(replay.gateSequence && replay.noDoubleCount
      && array(data?.replay?.misses).every(miss => miss?.recovered === true),
      'The replay crosses each gate once in order and recovers every recorded miss.',
      'Gate events must be exactly gate-1, gate-2, gate-3 once each, with recovered misses.'),
    'AC-12.4': outcome(replay.clock && replay.restart && finite(data?.replay?.bestFinish?.elapsed)
      && data.replay.bestFinish.elapsed === data.replay.elapsed,
      'Pause time is excluded, finish time agrees with active movement, and restart resets the clock.',
      'Provide pause/resume arithmetic, a matching finish elapsed value, and a reset restart run.'),
  };
}

function modelChecks(data) {
  const meshes = array(data?.meshes);
  const materials = array(data?.materials);
  const meshMap = new Map(meshes.map(mesh => [mesh?.name, mesh]));
  const materialMap = new Map(materials.map(material => [material?.name, material]));
  return {
    'AC-13.1': outcome(expected.models.meshes.every(name => meshMap.has(name))
      && meshes.filter(mesh => expected.models.meshes.includes(mesh?.name)).every(mesh => finite(mesh.vertices)
        && mesh.vertices > 0 && finite(mesh.clearance) && mesh.clearance > 0),
      'The airframe and accessories have named meshes with positive geometry and clearances.',
      'Provide all required named meshes with positive vertex and clearance measurements.'),
    'AC-13.2': outcome(meshMap.has('controller') && meshMap.has('goggles')
      && exactIds(data?.assembly?.parts, expected.models.meshes)
      && finite(data?.assembly?.scale) && data.assembly.scale > 0,
      'The controller and goggles are present as a coherent matched set.',
      'Provide controller and goggles meshes with matchedSet=true and scaleCoherent=true.'),
    'AC-13.3': outcome(expected.models.materials.every(name => materialMap.has(name))
      && materials.filter(material => expected.models.materials.includes(material?.name)).every(material =>
        material.response === 'distinct' && material.lighting === 'studio'),
      'Carbon, polymer, metal, rubber and lens materials have distinct studio responses.',
      'Provide each required material with response=distinct and lighting=studio.'),
    'AC-13.4': outcome(['orbit', 'zoom', 'explode', 'reset'].every(control => array(data?.viewer?.controls).includes(control))
      && data?.viewer?.resetTarget === 'assembled' && data?.export?.format === 'gltf'
      && data.export.meshCount === meshes.length && data.export.roundTripFormat === 'gltf',
      'The viewer controls return to assembly and the named glTF export reopens.',
      'Provide orbit, zoom, explode and reset controls plus a reopening glTF export.'),
  };
}

export function extractCreativeData(output) {
  return parseProductData(output);
}

export function checkCreativeProduct(type, output) {
  const parsed = parseProductData(output);
  const checkers = { site: siteChecks, promo: promoChecks, cinematic: cinematicChecks, game: gameChecks, models: modelChecks };
  const checks = checkers[type]?.(parsed.data) ?? {};
  if (!parsed.data) {
    return Object.fromEntries(Object.entries(checkers[type]?.(null) ?? {}).map(([id, check]) => [
      id, { passed: false, covered: true, evidence: `${check.evidence} ${parsed.reason}` },
    ]));
  }
  return checks;
}

export const creativeTargets = Object.freeze(expected);
