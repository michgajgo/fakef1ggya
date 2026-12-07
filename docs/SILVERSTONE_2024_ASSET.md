# Silverstone 2024 asset handoff

The original GLB (121,299,684 bytes) exceeds the regular 100 MiB GitHub file limit. The lossless gzip is 51,463,203 bytes; the handoff ZIP contains three gzip segments (20 MiB, 20 MiB, and 9,520,163 bytes) and a manifest. Extract and place the four files in `public/models/silverstone-2024/`. Upload each separately if using the GitHub website. Use the assembly script to validate and reconstruct the original into a temporary path for geometry analysis:

```sh
node scripts/assemble-silverstone.mjs public/models/silverstone-2024 /tmp/silverstone-2024.glb
node scripts/audit-circuit-glb.mjs /tmp/silverstone-2024.glb
```

Do not commit the reconstructed GLB. No external hosting or uploaded model bytes have been verified yet. Do not switch the playable map until coordinate alignment, terrain height, boundaries, pit lane and material categories are verified. Camera tuning is a separate preview change, not a claim of an exact Monoposto replica.

Source: Silverstone Circuit 2024 layout, Dave Love SketchFab, CC BY 4.0, https://sketchfab.com/3d-models/silverstone-circuit-2024-layout-bbaf4b12d5244c76998fd44f771fc0b3. License: https://creativecommons.org/licenses/by/4.0/. Compression is lossless.
