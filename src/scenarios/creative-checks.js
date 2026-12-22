import { evidence } from './common.js';

const expected = {
  site: { hotspots: ['camera', 'airframe', 'rotors'], kits: ['drone', 'flight-kit'] },
  promo: { reveal: ['lens', 'airframe'] },
  cinematic: { landmarks: ['start', 'arch', 'finish'] },
  game: { gates: ['gate-1', 'gate-2', 'gate-3'] },
  models: { meshes: ['airframe', 'shell', 'rotor-guard-1', 'rotor-guard-2', 'rotor-guard-3', 'rotor-guard-4', 'camera', 'controller', 'goggles'], materials: ['carbon', 'orange-polymer', 'brushed-metal', 'rubber', 'lens-glass'] },
};
const finite = value => typeof value === 'number' && Number.isFinite(value);
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const array = value => Array.isArray(value) ? value : [];
const hasText = value => typeof value === 'string' && value.trim().length > 0;
const exactIds = (items, ids) => { const values = array(items); return values.length === ids.length && values.every((item, index) => (typeof item === 'string' ? item : item?.id ?? item?.name) === ids[index]); };
const outcome = (passed, success, failure, covered = true) => evidence(passed, success, failure, covered);

function scanScripts(html) {
  const found = []; const nonScript = []; let cursor = 0;
  const scriptPattern = /<script\b/gi; const closePattern = /<\/script\s*>/gi;
  while (cursor < html.length) {
    const comment = html.indexOf('<!--', cursor);
    scriptPattern.lastIndex = cursor;
    const scriptMatch = scriptPattern.exec(html);
    const script = scriptMatch ? scriptMatch.index : -1;
    if (comment >= 0 && (script < 0 || comment < script)) {
      nonScript.push(html.slice(cursor, comment));
      const end = html.indexOf('-->', comment + 4);
      cursor = end < 0 ? html.length : end + 3;
      continue;
    }
    if (script < 0) { nonScript.push(html.slice(cursor)); break; }
    nonScript.push(html.slice(cursor, script));
    let openEnd = script + 7; let quote = '';
    while (openEnd < html.length) {
      const char = html[openEnd];
      if (quote) { if (char === quote) quote = ''; }
      else if (char === '"' || char === "'") quote = char;
      else if (char === '>') break;
      openEnd += 1;
    }
    if (openEnd >= html.length) break;
    closePattern.lastIndex = openEnd + 1;
    const close = closePattern.exec(html);
    if (!close) break;
    const content = html.slice(openEnd + 1, close.index);
    const attrs = html.slice(script + 7, openEnd);
    if (/\btype\s*=\s*["']application\/json["']/i.test(attrs) && /\bid\s*=\s*["']specmark-product["']/i.test(attrs)) found.push(content);
    cursor = close.index + close[0].length;
  }
  return { scripts: found, nonScript: nonScript.join('') };
}
function hasUsefulHtml(html) {
  const clean = html.replace(/<!--[\s\S]*?-->/g, '');
  const visible = clean.replace(/<\/(?:html|head|body)>/gi, '').replace(/<(?:html|head|body)\b[^>]*>/gi, '').replace(/<[^>]+>/g, '').trim();
  const elements = /<(?:main|section|article|header|nav|button|a|canvas|div|h[1-6]|p|img)\b/i.test(clean);
  return elements && visible.length > 0;
}
function validPoster(svg) {
  const clean = svg.replace(/<!--[\s\S]*?-->/g, '');
  const opening = /<svg\b([^>]*)>/i.exec(clean);
  if (!opening || !/\bxmlns\s*=\s*["']http:\/\/www\.w3\.org\/2000\/svg["']/i.test(opening[1]) || !/\bviewBox\s*=\s*["'][^"']+["']/i.test(opening[1])) return false;
  if (!/<\/svg\s*>/i.test(clean)
    || /<(?:script|foreignObject|iframe|object|embed|use|image|a|animate|animateMotion|animateTransform|set|mpath|style)\b/i.test(clean)
    || /\b(?:on[a-z]+|href|xlink:href|src|action|formaction)\s*=/i.test(clean)
    || /url\s*\(\s*(?:https?:|data:)/i.test(clean)) return false;
  return /<(?:path|rect|circle|ellipse|line|polyline|polygon|text)\b[^>]*>/i.test(clean);
}
function parseProductData(output) {
  const text = String(output ?? ''); const html = /^```html[ \t]*\r?\n([\s\S]*?)^```[ \t]*(?:\r?\n|$)/im.exec(text)?.[1];
  if (!html || !/<html\b/i.test(html) || !/<\/html>/i.test(html)) return { data: null, reason: 'Supply one complete fenced html document.' };
  const scanned = scanScripts(html); if (scanned.scripts.length !== 1 || !hasUsefulHtml(scanned.nonScript)) return { data: null, reason: 'Provide one product record and useful non-script HTML content.' };
  const svg = /^```svg[ \t]*\r?\n([\s\S]*?)^```[ \t]*(?:\r?\n|$)/im.exec(text)?.[1];
  if (!svg || !validPoster(svg)) return { data: null, reason: 'Supply a fenced svg poster with an SVG namespace, viewBox and static vector content.' };
  try { const data = JSON.parse(scanned.scripts[0].trim()); return object(data) ? { data, reason: '' } : { data: null, reason: 'The embedded application/json value must be an object.' }; } catch { return { data: null, reason: 'The embedded application/json block is malformed.' }; }
}

function siteChecks(data) {
  const hero = data?.hero; const hotspots = array(data?.explorer?.hotspots); const kits = array(data?.kits?.options); const chosen = data?.kits?.selected; const selectedKit = kits.find(item => item?.id === chosen); const responsive = data?.responsive; const validTarget = hasText(hero?.cta?.target) && /^#[A-Za-z][\w-]*$/.test(hero.cta.target);
  return {
    'AC-09.1': outcome(data?.product?.name === 'Kestrel R1' && hasText(hero?.benefit) && hasText(hero?.cta?.label) && validTarget, 'The product hero identifies Kestrel R1 and exposes a working internal action.', 'Hero evidence must contain the Kestrel R1 name, a benefit, and a labelled internal CTA target.'),
    'AC-09.2': outcome(data?.explorer?.keyboard === true && exactIds(hotspots, expected.site.hotspots) && new Set(hotspots.map(item => item?.tabIndex)).size === hotspots.length && hotspots.every((item, index) => Number.isInteger(item.tabIndex) && item.tabIndex === index && hasText(item.reveal) && item.reveal !== item.id), 'Camera, airframe and rotor hotspots have distinct keyboard-reachable reveals.', 'Provide keyboard=true and exactly camera, airframe and rotors with ordered tabIndex values and distinct non-empty reveals.'),
    'AC-09.3': outcome(exactIds(kits, expected.site.kits) && Boolean(selectedKit) && kits.every(item => Array.isArray(item.contents) && item.contents.length > 0) && kits[0].contents.length === 1 && kits[0].contents.includes('drone') && kits[1].contents.includes('drone') && kits[1].contents.includes('controller') && kits[1].contents.includes('goggles') && data?.kits?.confirmation === chosen, 'The drone-only and flight-kit contents, selection and confirmation agree.', 'Provide both kit IDs with independent contents, a valid selection, and matching confirmation.'),
    'AC-09.4': outcome(array(responsive?.breakpoints).includes('phone') && array(responsive?.breakpoints).includes('desktop') && responsive?.keyboard === true && responsive?.reducedMotion === true, 'Phone and desktop layouts declare keyboard input and reduced motion support.', 'Provide phone and desktop breakpoints with keyboard=true and reducedMotion=true.'),
  };
}
function clipsAreContiguous(clips) { return clips.length > 0 && clips.every((clip, index) => finite(clip?.start) && finite(clip?.duration) && clip.duration > 0 && (index === 0 ? clip.start === 0 : clip.start === clips[index - 1].start + clips[index - 1].duration)); }
function promoChecks(data) {
  const clips = array(data?.timeline); const reveal = clips.slice(0, 2); const flight = clips.find(clip => clip?.kind === 'flight'); const finish = clips.at(-1);
  return {
    'AC-10.1': outcome(clipsAreContiguous(clips) && reveal.length === 2 && reveal[0].kind === 'reveal' && reveal[1].kind === 'reveal' && reveal[0].subject === 'lens' && reveal[1].subject === 'airframe' && reveal[0].lighting === 'controlled', 'The contiguous timeline opens with a controlled lens reflection and then reveals the airframe.', 'The first two contiguous clips must be controlled lens and airframe reveals.'),
    'AC-10.2': outcome(Boolean(flight) && flight.location === 'water' && hasText(flight.feature) && flight.featureVisible === true && finite(flight.copyStart) && finite(flight.copyEnd) && flight.copyStart >= flight.start && flight.copyEnd <= flight.start + flight.duration && flight.copyStart < flight.copyEnd, 'The flight clip demonstrates a named visible benefit over water with timed copy overlap.', 'Provide a water flight clip with featureVisible=true and copy times inside the clip.'),
    'AC-10.3': outcome(Boolean(finish) && finish.kind === 'pack-shot' && finish.product === 'Kestrel R1' && hasText(finish.cta) && finish.duration >= 2, 'The final pack shot names the product, holds for two seconds, and includes a readable CTA.', 'The final clip must be a two-second-or-longer Kestrel R1 pack shot with a CTA.'),
    'AC-10.4': outcome(['pause', 'seek', 'replay'].every(control => array(data?.playback?.controls).includes(control)) && hasText(data?.playback?.export?.path) && finite(data?.playback?.export?.frameRate) && data.playback.export.frameRate > 0 && data.playback.export.framePacing === 'constant', 'Playback controls and a local export with a positive constant frame rate are present.', 'Provide pause, seek and replay controls plus a local constant-frame-rate export.'),
  };
}
function cinematicChecks(data) {
  const landmarks = array(data?.circuit?.landmarks); const tracks = array(data?.chase?.tracks); const samples = tracks.flatMap(track => array(track?.samples)); const overtake = array(data?.chase?.cuts).find(cut => cut?.kind === 'overtake'); const ending = data?.ending;
  const validSample = sample => object(sample) && finite(sample.t) && finite(sample.speed) && finite(sample.acceleration) && finite(sample.bankRadians) && finite(sample.rotorRpm) && sample.speed > 0 && sample.rotorRpm > 0;
  const continuous = tracks.length === 2 && tracks.every(track => { const trackSamples = array(track?.samples); return trackSamples.length >= 2 && trackSamples.every((sample, index) => validSample(sample) && (index === 0 || sample.t > trackSamples[index - 1].t)); });
  const speeds = samples.map(sample => sample.speed); const banks = samples.map(sample => sample.bankRadians); const rotors = samples.map(sample => sample.rotorRpm);
  const speedChange = speeds.length > 1 && speeds.some(speed => speed !== speeds[0]);
  const banking = banks.some(bank => bank !== 0);
  const rotorMotion = rotors.length > 1 && rotors.some(rpm => rpm !== rotors[0]);
  return {
    'AC-11.1': outcome(exactIds(landmarks, expected.cinematic.landmarks) && landmarks.every((landmark, index) => finite(landmark.t) && (index === 0 || landmark.t > landmarks[index - 1].t)), 'Start, arch and finish landmarks have ordered timestamps for the circuit.', 'Provide exactly start, arch and finish landmarks with strictly increasing numeric timestamps.'),
    'AC-11.2': outcome(continuous && speedChange && banking && rotorMotion, 'Both drone tracks contain ordered samples with acceleration, banking and rotor motion.', 'Provide two continuous tracks with valid timing, a real speed change, banking and changing rotor motion.'),
    'AC-11.3': outcome(Boolean(overtake) && overtake.axis === 'forward' && hasText(overtake.leaderBefore) && hasText(overtake.leaderAfter) && overtake.leaderBefore !== overtake.leaderAfter && overtake.firstPerson === true, 'The first-person overtake preserves the forward axis and records a leader change.', 'Provide a first-person overtake with forward axis and different leaders before and after.'),
    'AC-11.4': outcome(finite(ending?.resolvedAt) && finite(ending?.cameraSpeed) && ending.cameraSpeed <= 0.01 && array(ending?.replayFrames).length > 0 && hasText(data?.playback?.export?.path) && ['pause', 'replay'].every(control => array(data?.playback?.controls).includes(control)), 'The finish resolves, settles the camera, supports pause and replay, and exports locally.', 'Provide a resolved settled ending, replay frames, pause and replay controls, and a local export.'),
  };
}
function distance(a, b) { return Math.hypot((a.x ?? 0) - (b.x ?? 0), (a.y ?? 0) - (b.y ?? 0), (a.z ?? 0) - (b.z ?? 0)); }
function gameReplay(data) {
  const events = array(data?.replay?.events); const moves = events.filter(event => event?.type === 'move'); const gates = events.filter(event => event?.type === 'gate'); const pauseAt = events.find(event => event?.type === 'pause'); const resumeAt = events.find(event => event?.type === 'resume'); const restartAt = events.find(event => event?.type === 'restart'); const finish = events.find(event => event?.type === 'finish');
  const movement = moves.length > 1 && moves.every((move, index) => object(move) && finite(move.t) && finite(move.speed) && move.speed > 0 && [move.x, move.y, move.z].every(finite) && (index === 0 || (move.t > moves[index - 1].t && distance(move, moves[index - 1]) > 0 && distance(move, moves[index - 1]) <= move.speed * (move.t - moves[index - 1].t))));
  const eventTiming = events.every((event, index) => finite(event?.t) && (index === 0 || event.t >= events[index - 1].t)); const gateSequence = exactIds(gates, expected.game.gates); const noDoubleCount = new Set(gates.map(event => event.id)).size === gates.length; const courseGates = array(data?.course?.gates);
  const gateGeometry = gates.every(event => { const gate = courseGates.find(item => item?.id === event.id); return gate && finite(event.t) && Array.isArray(gate.position) && gate.position.length === 3 && [event.x, event.y, event.z].every(finite) && distance({ x: event.x, y: event.y, z: event.z }, { x: gate.position[0], y: gate.position[1], z: gate.position[2] }) <= gate.radius; });
  const activeDuration = moves.reduce((total, event, index) => index === 0 || !finite(event.t) || !finite(moves[index - 1].t) ? total : total + event.t - moves[index - 1].t, 0); const pausedDuration = pauseAt && resumeAt && finite(pauseAt.t) && finite(resumeAt.t) && resumeAt.t >= pauseAt.t ? resumeAt.t - pauseAt.t : null; const clock = finite(data?.replay?.elapsed) && pausedDuration !== null && finite(finish?.elapsed) && Math.abs(finish.elapsed - data.replay.elapsed) < 0.001 && Math.abs(data.replay.elapsed - (activeDuration - pausedDuration)) < 0.001; const restart = Boolean(restartAt) && restartAt.elapsed === 0 && hasText(restartAt.runId) && restartAt.runId !== data?.replay?.runId;
  return { movement: movement && eventTiming, gateSequence, noDoubleCount, gateGeometry, clock, restart };
}
function gameChecks(data) {
  const replay = gameReplay(data);
  return {
    'AC-12.1': outcome(array(data?.course?.gates).length === expected.game.gates.length && exactIds(data?.course?.gates, expected.game.gates) && data?.course?.meshCount > 0 && data?.course?.depthScale > 0 && data?.course?.depthCue === true && data.course.gates.every(gate => Array.isArray(gate.position) && gate.position.length === 3 && gate.position.every(finite) && finite(gate.radius) && gate.radius > 0), 'The rendered course contains three ordered gates with positive geometry and depth cues.', 'Provide gate-1, gate-2 and gate-3 in order with positive positions, radii, mesh geometry and depthCue=true.'),
    'AC-12.2': outcome(replay.movement && array(data?.controls?.inputs).includes('keyboard') && array(data?.controls?.inputs).includes('touch') && finite(data?.controls?.timeStep) && data.controls.timeStep > 0, 'Keyboard and touch controls are recorded with elapsed-time-consistent movement.', 'Movement samples must obey speed and elapsed-time bounds with both input modes enabled.'),
    'AC-12.3': outcome(replay.gateSequence && replay.noDoubleCount && replay.gateGeometry && array(data?.replay?.misses).every(miss => miss?.recovered === true), 'The replay crosses each gate once in order, at the gate geometry, and recovers every recorded miss.', 'Gate events must be exactly gate-1, gate-2, gate-3 once each at their geometry, with recovered misses.'),
    'AC-12.4': outcome(replay.clock && replay.restart && finite(data?.replay?.bestFinish?.elapsed) && data.replay.bestFinish.elapsed === data.replay.elapsed, 'Pause time is excluded, finish time agrees with active movement, and restart resets the clock.', 'Provide pause/resume arithmetic, a matching finish elapsed value, and a reset restart run.'),
  };
}
function modelChecks(data) {
  const meshes = array(data?.meshes); const materials = array(data?.materials); const uniqueMeshes = new Map(meshes.map(mesh => [mesh?.name, mesh])).size === meshes.length;
  return {
    'AC-13.1': outcome(uniqueMeshes && meshes.length === expected.models.meshes.length && meshes.every((mesh, index) => mesh?.name === expected.models.meshes[index] && finite(mesh.vertices) && mesh.vertices > 0 && finite(mesh.clearance) && mesh.clearance > 0), 'The airframe and accessories have named meshes with positive geometry and clearances.', 'Provide exactly the required named meshes with positive vertex and clearance measurements.'),
    'AC-13.2': outcome(exactIds(data?.assembly?.parts, expected.models.meshes) && data?.assembly?.matchedSet === true && data?.assembly?.scaleCoherent === true && finite(data?.assembly?.scale) && data.assembly.scale > 0 && finite(data?.assembly?.accessoryScale) && data.assembly.accessoryScale > 0 && data.assembly.accessoryScale / data.assembly.scale >= 0.1 && data.assembly.accessoryScale / data.assembly.scale <= 10, 'The controller and goggles form a matched set at a coherent scale with the airframe.', 'Provide the full assembly, matchedSet=true, scaleCoherent=true, and positive comparable assembly and accessory scales.'),
    'AC-13.3': outcome(array(materials).length === expected.models.materials.length && materials.every((material, index) => material?.name === expected.models.materials[index] && material?.response === 'distinct' && material?.lighting === 'studio'), 'Carbon, polymer, metal, rubber and lens materials have distinct studio responses.', 'Provide exactly each required material with response=distinct and lighting=studio.'),
    'AC-13.4': outcome(['orbit', 'zoom', 'explode', 'reset'].every(control => array(data?.viewer?.controls).includes(control)) && data?.viewer?.resetTarget === 'assembled' && data?.export?.format === 'gltf' && data.export.meshCount === meshes.length && data.export.roundTripFormat === 'gltf', 'The viewer controls return to assembly and the named glTF export reopens.', 'Provide orbit, zoom, explode and reset controls plus a reopening glTF export.'),
  };
}
export function extractCreativeData(output) { return parseProductData(output); }
export function checkCreativeProduct(type, output) { const parsed = parseProductData(output); const checkers = { site: siteChecks, promo: promoChecks, cinematic: cinematicChecks, game: gameChecks, models: modelChecks }; const checks = checkers[type]?.(parsed.data) ?? {}; if (!parsed.data) return Object.fromEntries(Object.entries(checkers[type]?.(null) ?? {}).map(([id, check]) => [id, { passed: false, covered: true, evidence: `${check.evidence} ${parsed.reason}` }])); return checks; }
export const creativeTargets = Object.freeze(expected);
