# Street furniture (CC0)

These GLB/glTF props and their textures come from [Poly Haven](https://polyhaven.com/)
and are released under **CC0 1.0** (public domain). No attribution is required, but the
source is recorded here anyway so it is traceable.

They are all from the `hidden_alley` collection, which Poly Haven scanned as a single
coherent set, so the props share lighting and scale.

## Why these are here

The site is a relativistic walk through a street. At beta 0.85 the lens consumes about
142 degrees of world spread across a 46-degree frame, so the view is magnified roughly
2.7x. A procedurally generated box carries almost no high-frequency detail, so under
that magnification it turns into a featureless smear -- which is exactly what made the
effect look wrong no matter how correct the maths was.

These are real photogrammetry scans. The fire hydrant alone is 86k triangles, the street
lamp 30k. That density is what survives the magnification and keeps the warped view
reading as a place instead of as noise.

## Optimisation

* Downloaded at 1k texture resolution, keeping only `diff`, `nor_gl` and `arm` maps.
* Textures re-encoded to 512 px JPEG q82: 92.7 MB -> 4.0 MB (the geometry is what matters).
* Scattered copies are merged into one mesh per material at load time: 1383 draw calls
  became 58.

## Files

`manifest.json` lists the glTF files present. Textures live under `textures/` and are
referenced by relative URI from each glTF.
