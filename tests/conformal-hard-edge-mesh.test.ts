import { expect, test } from "bun:test"
import {
  createCollisionSolid,
  loadCollisionManifold,
  prepareCollisionMesh,
} from "../lib"

test("prepareCollisionMesh accepts large conformal hard-edged GLB meshes without merge vectors", async () => {
  const manifold = await loadCollisionManifold()
  const cube = manifold.Manifold.cube([80, 80, 10], false)
  const raw = cube.getMesh()
  cube.delete()

  const vertProperties: number[] = []
  const triVerts: number[] = []
  for (let i = 0; i < raw.triVerts.length; i++) {
    const v = raw.triVerts[i]!
    vertProperties.push(
      raw.vertProperties[v * 3]!,
      raw.vertProperties[v * 3 + 1]!,
      raw.vertProperties[v * 3 + 2]!,
      0,
      0,
      1,
    )
    triVerts.push(i)
  }

  const prepared = prepareCollisionMesh(
    { numProp: 6, vertProperties, triVerts },
    manifold,
  )
  const solid = createCollisionSolid(prepared, manifold)
  try {
    expect(solid.status()).toBe("NoError")
    expect(solid.volume()).toBeCloseTo(64_000, 3)
  } finally {
    solid.delete()
  }
})
