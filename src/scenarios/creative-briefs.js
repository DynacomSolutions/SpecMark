// Each part has separate instructions and an acceptance criterion.
// Review dimensions measure the finished product. Scope indexes are zero-based.
export const creativeBriefs = [
  {
    id: 'BM-09', type: 'site', category: 'Web design', title: 'Interactive launch website', image: 0,
    summary: 'Launch the Kestrel R1 racing drone with a cinematic landing page, a product explorer and a responsive kit builder.',
    brief: 'Create a polished marketing website for the fictional Kestrel R1. Guide first-time pilots from the first screen to a configured kit. Make every action work offline.',
    parts: [
      ['Art-direct the opening', 'Build a full-bleed product hero with original artwork, a clear benefit and a working call to action.', 'The first screen identifies the drone and leads to a useful action.'],
      ['Explore the hardware', 'Create an interactive explainer for the camera, airframe and guarded rotors. Update the visual and copy together.', 'Each hotspot reveals a distinct feature and can be reached by keyboard.'],
      ['Configure a flight kit', 'Offer a drone-only and a flight kit option. Let users compare what is included and revise the selection before confirmation.', 'Selection, contents and confirmation stay in sync.'],
      ['Adapt the experience', 'Make navigation, text and interactions work on phones, with keyboard controls and reduced motion.', 'The page reflows cleanly and respects input and motion preferences.'],
    ],
    rubric: [
      ['Visual direction', 'Composition, typography and imagery make the drone the focal point.', [0, 1]],
      ['Product story', 'The copy and sequence explain what is special about the R1.', [0, 1]],
      ['Interaction', 'Controls, transitions and feedback make exploration effortless.', [1, 2]],
      ['Conversion', 'The next action is clear and the kit summary is correct.', [0, 2]],
      ['Responsive layout', 'The design stays intentional from phone to widescreen.', [3]],
      ['Accessibility', 'Keyboard focus, contrast and reduced motion work throughout.', [3]],
      ['Originality', 'The experience feels specific to this product.'],
    ],
  },
  {
    id: 'BM-10', type: 'promo', category: 'Video', title: 'Product launch film', image: 1,
    summary: 'Turn a macro lens reveal into a fast coastal flight and a memorable end frame for a short promotional film.',
    brief: 'Produce a high-fidelity promotional film for the Kestrel R1. Combine precise product lighting, purposeful camera movement and concise on-screen copy. Deliver a playable sequence with a local video export.',
    parts: [
      ['Reveal the product', 'Open on a lens reflection, then pull back until the complete silhouette is clear.', 'The reveal establishes the camera and silhouette with controlled lighting.'],
      ['Demonstrate flight', 'Show the R1 launching and banking over water. Time the feature copy to what is visible.', 'The action clearly demonstrates a product benefit.'],
      ['Resolve the story', 'Transition to a composed pack shot, product name and one legible call to action.', 'The final frame holds long enough to read and recalls the product.'],
      ['Play and export', 'Provide pause, seek and replay. Export the timed sequence as a local video file with consistent frame pacing.', 'Playback controls and exported footage match the intended cut.'],
    ],
    rubric: [
      ['Opening impact', 'The reveal earns attention immediately.', [0]],
      ['Product fidelity', 'Colour, scale, reflections and silhouette remain consistent.', [0, 1, 2]],
      ['Motion and timing', 'Camera movement and cuts have purpose and continuity.', [0, 1, 2]],
      ['Message', 'The demonstration conveys a clear benefit and the closing copy reads easily.', [1, 2]],
      ['Playback quality', 'Playback, seeking and the exported film are smooth and complete.', [3]],
      ['Originality', 'The film has a distinctive concept and visual language.'],
    ],
  },
  {
    id: 'BM-11', type: 'cinematic', category: 'Video', title: 'Game cinematic', image: 2,
    summary: 'Direct a high-speed race through sea stacks at sunset. Keep the geography, camera movement and flight physics convincing.',
    brief: 'Create an original high-fidelity game cinematic for the fictional Tidal Circuit. Follow a Kestrel R1 through a coastal chase. Build animated 3D scenes with reproducible playback and local video export.',
    parts: [
      ['Establish the circuit', 'Introduce the start, a stone arch and the finish beacon in a sweeping coastal establishing shot.', 'The viewer can follow the race direction and landmarks.'],
      ['Choreograph the chase', 'Animate two drones with believable acceleration, banking, rotor motion and near misses.', 'Both flight paths remain continuous and physically credible.'],
      ['Stage the overtake', 'Cut from chase camera to first person during a spray-filled pass through the arch. Preserve the action axis.', 'The viewer can identify the leader before and after the cut.'],
      ['Finish and replay', 'Land the finish beat, settle the camera and allow pause, replay and local video export.', 'The ending resolves the race and remains reproducible.'],
    ],
    rubric: [
      ['World fidelity', 'Scale, water, atmosphere and lighting create a coherent location.', [0, 2]],
      ['Cinematography', 'Framing and cuts preserve direction and subject clarity.', [0, 2, 3]],
      ['Flight physics', 'Momentum, rotor motion and banking feel plausible.', [1, 2]],
      ['Animation', 'Objects and camera paths move smoothly without clipping.', [1, 2, 3]],
      ['Narrative', 'The chase builds tension and has a clear payoff.'],
      ['Playback quality', 'The replay and export preserve timing and visual quality.', [3]],
      ['Originality', 'The sequence has its own recognisable identity.'],
    ],
  },
  {
    id: 'BM-12', type: 'game', category: 'Games', title: 'Playable WebGL race', image: 3,
    summary: 'Pilot the R1 through glowing gates over open water. Test the controls, collision physics, race timing and replay loop.',
    brief: 'Build Tidal Circuit, an original playable WebGL drone racer. Navigate a coastal course through glowing gates in order. Give players a clear start, a sense of speed and a reason to retry.',
    parts: [
      ['Build the course', 'Render a navigable 3D coastal course with lit gates, clear depth cues and an obvious racing line.', 'A real WebGL scene shows a legible route with depth.'],
      ['Tune flight controls', 'Implement responsive steering, banking and throttle with keyboard and touch controls. Integrate movement by elapsed time.', 'Controls respond consistently across input types and frame rates.'],
      ['Test gates and collisions', 'Detect crossings and misses in order. Give immediate feedback and recover safely after a crash.', 'Gates count once and invalid crossings cannot skip the route.'],
      ['Finish and restart', 'Show elapsed time, progress and the best valid finish. Support pause, resume and a clean restart.', 'The clock, finish state and restart behave consistently on repeat runs.'],
    ],
    rubric: [
      ['Playability', 'The goal is clear. Steering and feedback make the course enjoyable.', [1, 2, 3]],
      ['Glitches', 'High scores mean no clipping, flicker, jitter or visual pops.'],
      ['Bugs', 'High scores mean controls, gates, pause and restart work reliably.', [1, 2, 3]],
      ['Speed', 'Frame pacing, perceived speed and input latency feel right on the target device.'],
      ['Visual fidelity', 'Depth, scale, lighting and materials form a convincing world.', [0]],
      ['Graphics', 'Silhouettes, effects, gates and the HUD stay sharp and readable.', [0, 2, 3]],
      ['Animation', 'Banking, camera motion, impacts and recovery are smooth and believable.', [1, 2]],
      ['Originality', 'The course and mechanics create a distinctive racing experience.'],
    ],
  },
  {
    id: 'BM-13', type: 'models', category: '3D', title: '3D product collection', image: 4,
    summary: 'Model the drone, controller and goggles as a matched set. Inspect geometry, surface detail and an exploded assembly.',
    brief: 'Build high-fidelity reusable 3D models of the Kestrel R1, its two-stick controller and FPV goggles. Use real geometry and named meshes. Include an interactive viewer and local mesh export.',
    parts: [
      ['Model the airframe', 'Build the chassis, shell, guarded rotors, motor mounts and recessed camera at a coherent scale.', 'The airframe has accurate clearances, convincing thickness and separate moving parts.'],
      ['Build the accessories', 'Create a two-stick controller and fitted goggles with a visor, strap and controls.', 'Accessories share the design language and make sense from every angle.'],
      ['Light the materials', 'Distinguish carbon fibre, painted orange polymer, brushed metal, rubber and lens glass under studio lights.', 'Materials respond differently as the camera or lighting moves.'],
      ['Inspect and export', 'Add orbit, zoom, exploded assembly, reset and an export of named geometry to a reusable 3D format.', 'The viewer returns to the assembled state and the export reopens correctly.'],
    ],
    rubric: [
      ['Geometry', 'Contours, bevels, thickness and joins hold up at close range.', [0, 1]],
      ['Proportions', 'Scale, symmetry and physical clearances are plausible.', [0, 1]],
      ['Material fidelity', 'Texture, reflections and highlights distinguish each surface.', [2]],
      ['Lighting', 'The studio setup reveals form without hiding detail.', [2]],
      ['Assembly', 'Part hierarchy, pivots and exploded movement are useful.', [0, 3]],
      ['Asset usability', 'Orbit and export work and the exported meshes are reusable.', [3]],
      ['Originality', 'The collection shares a distinctive industrial design.'],
    ],
  },
];

export function productRubric(brief, selected) {
  return brief.rubric.flatMap(([label, description, scope], index) =>
    scope && !scope.some(part => selected.includes(part)) ? [] :
      [{ id: 'RC-' + brief.id.slice(3) + '.' + (index + 1), label, description }]);
}
