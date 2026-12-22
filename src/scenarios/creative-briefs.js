// Each part has separate instructions and an acceptance criterion.
// Review dimensions measure the finished product. Scope indexes are zero-based.
export const creativeBriefs = [
  {
    id: 'BM-09', type: 'site', category: 'Web design', title: 'Interactive launch website', image: 0,
    summary: 'Launch the Kestrel R1 racing drone with an Apple/Awwwards-tier 3D scroll showcase, studio PBR lighting, interactive hardware hotspots and a kit configurator.',
    brief: [
      'Create a flagship, Apple/Awwwards-tier 3D interactive product launch website for the fictional Kestrel R1 racing drone.',
      'Open with a full-bleed WebGL2 / Three.js studio hero where the Kestrel R1 smoothly rotates, pitches and shifts lighting and shade as the visitor scrolls.',
      'Use real PBR materials (clearcoat glossy orange shell, procedural woven carbon fibre, brushed metal motor bells, dark elastomer and recessed optical glass) under a PMREMGenerator / RoomEnvironment studio lighting rig with ACESFilmicToneMapping, specular rim highlights and subtle bloom.',
      'Pair the 3D showcase with refined dark editorial typography, frosted-glass HUD panels, scroll-driven parallax storytelling, interactive hotspot camera focus transitions and a live flight-kit configurator.',
    ].join(' '),
    parts: [
      ['Art-direct the opening', 'Build a full-bleed scroll-animated 3D studio hero with dynamic rim lighting, PBR reflections, editorial typography, a clear product benefit and a working internal CTA.', 'The first screen showcases the 3D Kestrel R1 with studio lighting and leads to a useful action.'],
      ['Explore the hardware', 'Create an interactive 3D hardware explorer with keyboard-reachable hotspots for the camera, airframe and guarded rotors that smoothly dolly/focus the 3D camera while updating rich technical copy.', 'Each hotspot focuses the 3D view on a distinct feature and can be reached by keyboard.'],
      ['Configure a flight kit', 'Build a tactile configurator comparing the drone-only and full flight-kit options with live visual/pricing/contents updates and a synced confirmation state.', 'Selection, contents and confirmation stay in sync.'],
      ['Adapt the experience', 'Ensure responsive layout, frosted-glass navigation, keyboard controls, accessible contrast and prefers-reduced-motion fallbacks from phone to widescreen.', 'The page reflows cleanly and respects input and motion preferences.'],
    ],
    rubric: [
      ['Visual direction', 'Studio 3D lighting, PBR materials, composition and editorial typography make the drone look flagship.', [0, 1]],
      ['Product story', 'Scroll choreography and concise copy explain what makes the R1 special.', [0, 1]],
      ['Interaction', 'Camera transitions, hotspot focus, configurator controls and tactile feedback feel effortless.', [1, 2]],
      ['Conversion', 'The next action is clear and the kit summary and confirmation are accurate.', [0, 2]],
      ['Responsive layout', 'The design stays intentional and non-overflowing from phone to widescreen.', [3]],
      ['Accessibility', 'Keyboard focus, contrast and reduced motion work throughout.', [3]],
      ['Originality', 'The experience feels bespoke and flagship-grade rather than a generic template.'],
    ],
  },
  {
    id: 'BM-10', type: 'promo', category: 'Video', title: 'Product launch film', image: 1,
    summary: 'Direct a studio-lit 3D commercial from a macro lens and condensation reveal into a coastal flight sequence with real WebM video export.',
    brief: [
      'Direct a flagship, studio-lit 3D commercial launch film for the Kestrel R1 in real-time WebGL2 / Three.js.',
      'Open on a macro optical-lens reflection with studio key, rim and fill lights, volumetric light shafts, subtle surface condensation/micro-detail and rack-focus depth of field, then execute smooth cinematic dolly and orbit cuts into a high-speed coastal flight demonstration and a composed end-frame pack shot.',
      'Use ACESFilmicToneMapping, PMREM studio reflections, UnrealBloomPass highlights, crisp kinetic typography synced to camera beats and real MediaRecorder WebM canvas export with constant frame pacing.',
    ].join(' '),
    parts: [
      ['Reveal the product', 'Open on a macro lens reflection with controlled studio key/rim lighting and rack-focus depth of field, then dolly back until the complete carbon and glossy orange silhouette is clear.', 'The reveal establishes the lens, lighting and silhouette with controlled studio craft.'],
      ['Demonstrate flight', 'Cut smoothly into a high-speed coastal flight where the R1 banks over reflective animated water with volumetric atmosphere and timed feature typography.', 'The action clearly demonstrates a product benefit over water with synced copy.'],
      ['Resolve the story', 'Transition to a composed studio pack shot with specular rim highlights, the Kestrel R1 title and one legible call to action held for at least two seconds.', 'The final frame holds long enough to read and recalls the product.'],
      ['Play and export', 'Provide a sleek transport bar with pause, scrub/seek, replay and real MediaRecorder canvas-to-WebM local video export with consistent frame pacing.', 'Playback controls and exported footage match the intended cut.'],
    ],
    rubric: [
      ['Opening impact', 'The macro lens reveal and studio lighting earn attention immediately.', [0]],
      ['Product fidelity', 'PBR materials, reflections, scale and silhouette stay consistent across shots.', [0, 1, 2]],
      ['Motion and timing', 'Dolly/orbit curves, cuts and typography beats have cinematic purpose and continuity.', [0, 1, 2]],
      ['Message', 'The flight demonstration conveys a clear benefit and the closing copy reads easily.', [1, 2]],
      ['Playback quality', 'Playback, seeking and the exported WebM film are smooth and complete.', [3]],
      ['Originality', 'The commercial has a distinctive directorial voice and visual language.'],
    ],
  },
  {
    id: 'BM-11', type: 'cinematic', category: 'Video', title: 'Game cinematic', image: 2,
    summary: 'Direct an Unreal/RTX-inspired golden-hour coastal canyon chase in real-time Three.js with volumetric fog, animated ocean reflections and chase-to-FPV cuts.',
    brief: [
      'Direct a flagship, Unreal/Lumen/RTX-inspired real-time 3D game cinematic for the fictional Tidal Circuit in WebGL2 / Three.js.',
      'Follow two Kestrel R1 drones tearing through a golden-hour coastal canyon of weathered sea stacks and a towering stone arch over animated Gerstner/normal-mapped ocean waves with golden specular reflections.',
      'Use PBR materials, ACESFilmicToneMapping, HDR environment reflections, volumetric fog and god rays, selective bloom, spinning motion-blurred rotors, water-spray particles and smooth 60fps chase-to-FPV camera choreography with reproducible playback and local WebM export.',
    ].join(' '),
    parts: [
      ['Establish the circuit', 'Open with a sweeping golden-hour aerial establishing shot revealing the start line, coastal stone arch and glowing finish beacon over reflective ocean waves.', 'The viewer can follow the race direction and coastal landmarks.'],
      ['Choreograph the chase', 'Animate two detailed 3D drones along spline paths with believable acceleration, aerodynamic banking, high-RPM rotor blur, heat/wake trails and near misses.', 'Both flight paths remain continuous and physically credible.'],
      ['Stage the overtake', 'Execute a dramatic cut from chase camera to first-person FPV during a spray-filled pass through the stone arch while preserving the forward action axis.', 'The viewer can identify the leader before and after the cut.'],
      ['Finish and replay', 'Land the finish beat as the camera smoothly settles to rest, and provide pause, replay and real local WebM video export.', 'The ending resolves the race and remains reproducible.'],
    ],
    rubric: [
      ['World fidelity', 'Golden-hour lighting, ocean reflections, sea stacks and volumetric atmosphere form a convincing coastal world.', [0, 2]],
      ['Cinematography', 'Framing, lens feel and chase-to-FPV cuts preserve direction and subject clarity.', [0, 2, 3]],
      ['Flight physics', 'Momentum, rotor motion, banking and spray feel physically plausible.', [1, 2]],
      ['Animation', 'Spline flight paths and camera rigs move smoothly at 60fps without clipping.', [1, 2, 3]],
      ['Narrative', 'The chase builds tension and lands a satisfying overtake and finish.', [1, 2, 3]],
      ['Playback quality', 'Replay and local WebM export preserve timing and visual fidelity.', [3]],
      ['Originality', 'The cinematic has a memorable, AAA visual identity.'],
    ],
  },
  {
    id: 'BM-12', type: 'game', category: 'Games', title: 'Playable WebGL race', image: 3,
    summary: 'Pilot the Kestrel R1 in an AAA arcade WebGL2/Three.js coastal flight racer with volumetric bloom gates, animated ocean reflections and dynamic chase camera.',
    brief: [
      'Build Tidal Circuit, an AAA arcade-grade playable 3D coastal drone racer in WebGL2 / Three.js.',
      'Fly a detailed Kestrel R1 through glowing volumetric bloom gates suspended over animated golden-hour ocean reflections and coastal sea stacks.',
      'Deliver a dynamic chase camera with banking tilt and FOV speed-warp, particle slipstream trails, responsive delta-time flight physics, a crisp diegetic HUD with lap/gate timing, crash recovery and instant zero-friction retry.',
    ].join(' '),
    parts: [
      ['Build the course', 'Render a high-fidelity 3D coastal course with animated water reflections, sea-stack landmarks, volumetric bloom gates, depth fog and an unmistakable racing line.', 'A real 3D WebGL scene shows a legible coastal route with strong depth cues.'],
      ['Tune flight controls', 'Implement responsive delta-time steering, pitch, banking and throttle with keyboard and touch controls plus dynamic chase-camera banking and FOV speed-warp.', 'Controls respond consistently across input types and frame rates.'],
      ['Test gates and collisions', 'Detect ordered gate crossings, misses and obstacle collisions with particle/audio-visual feedback and smooth safe recovery after a crash.', 'Gates count once in order and invalid crossings cannot skip the route.'],
      ['Finish and restart', 'Render a crisp diegetic HUD showing active elapsed time (excluding pause), gate progress and best valid finish, with pause, resume and instant clean restart.', 'The clock, finish state and restart behave consistently on repeat runs.'],
    ],
    rubric: [
      ['Playability', 'The racing line is unmistakable and steering, banking and feedback feel rewarding.', [1, 2, 3]],
      ['Glitches', 'High scores mean no clipping, flicker, jitter or camera pops.'],
      ['Bugs', 'High scores mean controls, ordered gates, pause exclusion and restart work reliably.', [1, 2, 3]],
      ['Speed', '60fps pacing, FOV speed-warp, particle trails and low input latency sell real velocity.'],
      ['Visual fidelity', 'Water reflections, golden-hour lighting, bloom gates and PBR drone craft form a convincing world.', [0]],
      ['Graphics', 'Silhouettes, volumetric effects, gates and the diegetic HUD stay sharp and readable.', [0, 2, 3]],
      ['Animation', 'Banking, camera inertia, rotor spin, impacts and recovery are smooth and believable.', [1, 2]],
      ['Originality', 'The course and flight feel create a distinctive arcade racing experience.'],
    ],
  },
  {
    id: 'BM-13', type: 'models', category: '3D', title: '3D product collection', image: 4,
    summary: 'Inspect a museum-grade PBR 3D studio showcase of the Kestrel R1, controller and FPV goggles with exploded assembly, lighting rigs and real glTF export.',
    brief: [
      'Build a museum-grade PBR 3D studio product showcase and turntable for the Kestrel R1 drone, its two-stick controller and FPV goggles in WebGL2 / Three.js.',
      'Craft high-poly procedural geometry using LatheGeometry, ExtrudeGeometry with bevels, sculpted shells, chamfered edges, cooling vents, antenna masts and recessed optical assemblies — never flat primitive boxes.',
      'Light the matched set under HDRI PMREM studio lighting (RoomEnvironment + interactive studio lighting rig toggles) with physically distinct PBR materials (procedural woven carbon fibre normal/roughness map, clearcoat glossy orange polymer, anisotropic brushed metal, matte elastomer rubber and refractive optical glass), smooth animated exploded assembly, OrbitControls and real GLTFExporter download.',
    ].join(' '),
    parts: [
      ['Model the airframe', 'Build high-poly procedural geometry for the chassis, bevelled glossy orange shell, four guarded rotors, motor mounts and recessed optical camera at coherent scale.', 'The airframe has accurate clearances, convincing wall thickness and separate moving parts.'],
      ['Build the accessories', 'Craft a matched ergonomic two-stick controller (gimbals, switches, textured grips) and fitted FPV goggles (bevelled visor, foam cushion, strap, antennas).', 'Accessories share the industrial design language and hold up from every angle.'],
      ['Light the materials', 'Distinguish procedural woven carbon fibre, clearcoat orange polymer, brushed metal, matte rubber and refractive lens glass under PMREM studio lighting with interactive studio rig toggles.', 'Materials respond distinctly as the camera or studio lighting rig moves.'],
      ['Inspect and export', 'Provide damped orbit, zoom, smooth animated exploded assembly, reset to assembled state and real GLTFExporter export of named meshes to a reusable .gltf file.', 'The viewer returns cleanly to the assembled state and exports named glTF geometry.'],
    ],
    rubric: [
      ['Geometry', 'Sculpted contours, bevels, wall thickness and mechanical joins hold up in macro close-ups.', [0, 1]],
      ['Proportions', 'Scale, symmetry and physical clearances across drone and accessories are plausible.', [0, 1]],
      ['Material fidelity', 'Procedural normal/roughness maps, clearcoat, reflections and refraction distinguish every surface.', [2]],
      ['Lighting', 'PMREM studio lighting and rim highlights reveal form without crushing shadow detail.', [2]],
      ['Assembly', 'Named part hierarchy, pivots and smooth animated exploded movement are accurate and useful.', [0, 3]],
      ['Asset usability', 'Orbit, zoom, explode, reset and real glTF export work reliably and produce reusable named meshes.', [3]],
      ['Originality', 'The matched hardware collection shows cohesive, flagship industrial design.'],
    ],
  },
];

export function productRubric(brief, selected) {
  return brief.rubric.flatMap(([label, description, scope], index) =>
    scope && !scope.some(part => selected.includes(part)) ? [] :
      [{ id: 'RC-' + brief.id.slice(3) + '.' + (index + 1), label, description }]);
}
