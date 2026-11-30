# Street furniture (CC0)

`props.gltf` contains 18 real photogrammetry props from
[Poly Haven](https://polyhaven.com/)'s `hidden_alley` collection, released under
**CC0 1.0** (public domain). No attribution is required; it is recorded here so the source
stays traceable.

## Why these are here

At beta 0.85 the lens consumes about 142 degrees of world spread across a 46-degree frame,
so the view is magnified roughly 2.7x. A procedurally generated box carries almost no
high-frequency detail, so under that magnification it becomes a featureless smear -- which
is exactly what made the effect look wrong no matter how correct the maths was. Real
scanned geometry is what survives the warp.

## Why it is one file

Shipping the 20 source glTF files meant 133 HTTP requests (20 glTF + 20 .bin + 93 textures).
On a high-latency link that is minutes of loading. Everything is now packed into this single
glTF with embedded buffers and textures:

* geometry: 7.6 MB (the two heaviest models were dropped -- an 86k-triangle fire hydrant and
  a 3 MB chainlink fence, both of which read as noise at the distance they appear)
* textures: re-encoded to 256 px JPEG q72, 3.6 MB -> 0.7 MB
* total: 10.3 MB in one request

## Rebuilding

The packer walked each source glTF, copied its buffer views and accessors with offsets
applied, deduplicated textures by filename, and emitted one scene with a named wrapper node
per prop. The runtime then merges the placed copies into one mesh per material: 1383 draw
calls became 44.
