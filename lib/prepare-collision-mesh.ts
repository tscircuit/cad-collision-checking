import { geometries, measurements, geom3ToIndexedMesh } from "@tscircuit/jscad"
import type { ManifoldToplevel } from "@tscircuit/manifold-2d"
import { createCollisionSolid, serializeCollisionMesh } from "./collision-mesh"
import type { CollisionMesh } from "./types"

/** Prepare imported triangle surfaces for collision checking. Points are in
 * right-handed world millimetres (+Z above); triangle winding is outward CCW.
 * Valid solids take the unchanged path. For nonconforming triangle boundaries,
 * reuse the JSCAD kernel's boundary subdivision, with its adjustment tolerance
 * capped at 0.001 mm. This does not cap holes, create hulls, or replace surfaces.
 * Open/invalid meshes and models requiring a coarser adjustment still throw.
 * The returned mesh owns no WASM resources; the input is never modified.
 */
export function prepareCollisionMesh(
  mesh: CollisionMesh,
  manifold: ManifoldToplevel,
): CollisionMesh {
  const vertexCount = mesh.vertProperties.length / mesh.numProp
  if (
    !Number.isInteger(mesh.numProp) ||
    mesh.numProp < 3 ||
    !Number.isInteger(vertexCount) ||
    vertexCount === 0 ||
    mesh.triVerts.length === 0 ||
    mesh.triVerts.length % 3 !== 0 ||
    mesh.vertProperties.some((value) => !Number.isFinite(value)) ||
    mesh.triVerts.some(
      (index) => !Number.isInteger(index) || index < 0 || index >= vertexCount,
    )
  )
    throw new Error("Collision geometry requires finite indexed triangles")

  const validated = (candidate: CollisionMesh) => {
    const solid = createCollisionSolid(candidate, manifold)
    try {
      return serializeCollisionMesh(solid)
    } finally {
      solid.delete()
    }
  }
  try {
    return validated(mesh)
  } catch {
    // Legacy JSCAD OBJ/GLB exports can have split per-face vertices or
    // nonconforming T-junction edges. Try exact position welding first before
    // falling back to JSCAD boundary subdivision.
  }
  let tableSize = 16
  while (tableSize < vertexCount * 2) tableSize <<= 1
  const tableMask = tableSize - 1
  const tableSlots = new Int32Array(tableSize).fill(-1)
  const remap = new Int32Array(vertexCount)
  const weldedBits = new Uint32Array(vertexCount * 3)
  const weldedPositions: number[] = []
  const coords = new Float32Array(3)
  const bits = new Uint32Array(coords.buffer)
  let weldedCount = 0
  for (let v = 0; v < vertexCount; v++) {
    const offset = v * mesh.numProp
    coords[0] = mesh.vertProperties[offset] ?? 0
    coords[1] = mesh.vertProperties[offset + 1] ?? 0
    coords[2] = mesh.vertProperties[offset + 2] ?? 0
    if (coords[0] === 0) coords[0] = 0
    if (coords[1] === 0) coords[1] = 0
    if (coords[2] === 0) coords[2] = 0
    const b0 = bits[0]!
    const b1 = bits[1]!
    const b2 = bits[2]!
    let slot =
      ((Math.imul(b0, 73856093) ^
        Math.imul(b1, 19349663) ^
        Math.imul(b2, 83492791)) >>>
        0) &
      tableMask
    let mapped = -1
    while (true) {
      const candidate = tableSlots[slot]!
      if (candidate === -1) {
        mapped = weldedCount++
        tableSlots[slot] = mapped
        weldedBits[mapped * 3] = b0
        weldedBits[mapped * 3 + 1] = b1
        weldedBits[mapped * 3 + 2] = b2
        weldedPositions.push(coords[0], coords[1], coords[2])
        break
      }
      if (
        weldedBits[candidate * 3] === b0 &&
        weldedBits[candidate * 3 + 1] === b1 &&
        weldedBits[candidate * 3 + 2] === b2
      ) {
        mapped = candidate
        break
      }
      slot = (slot + 1) & tableMask
    }
    remap[v] = mapped
  }
  if (weldedCount < vertexCount) {
    let conformal = true
    const edgeBalance = new Map<number, number>()
    const weldedIndices = new Array<number>(mesh.triVerts.length)
    for (let i = 0; i < mesh.triVerts.length; i += 3) {
      const a = remap[mesh.triVerts[i]!]!
      const b = remap[mesh.triVerts[i + 1]!]!
      const c = remap[mesh.triVerts[i + 2]!]!
      if (a === b || b === c || c === a) {
        conformal = false
        break
      }
      weldedIndices[i] = a
      weldedIndices[i + 1] = b
      weldedIndices[i + 2] = c
      const e0 = a < b ? a * weldedCount + b : b * weldedCount + a
      edgeBalance.set(e0, (edgeBalance.get(e0) ?? 0) + (a < b ? 1 : -1))
      const e1 = b < c ? b * weldedCount + c : c * weldedCount + b
      edgeBalance.set(e1, (edgeBalance.get(e1) ?? 0) + (b < c ? 1 : -1))
      const e2 = c < a ? c * weldedCount + a : a * weldedCount + c
      edgeBalance.set(e2, (edgeBalance.get(e2) ?? 0) + (c < a ? 1 : -1))
    }
    if (conformal) {
      for (const balance of edgeBalance.values()) {
        if (balance !== 0) {
          conformal = false
          break
        }
      }
    }
    if (conformal) {
      try {
        return validated({
          numProp: 3,
          vertProperties: weldedPositions,
          triVerts: weldedIndices,
        })
      } catch {
        // Fall back to JSCAD boundary subdivision if Manifold rejects geometry.
      }
    }
  }
  const polygons: [number, number, number][][] = []
  for (let i = 0; i < mesh.triVerts.length; i += 3) {
    polygons.push(
      mesh.triVerts.slice(i, i + 3).map((index) => {
        const offset = index * mesh.numProp
        return [
          mesh.vertProperties[offset]!,
          mesh.vertProperties[offset + 1]!,
          mesh.vertProperties[offset + 2]!,
        ]
      }),
    )
  }
  const geometry = geometries.geom3.fromPoints(polygons)
  // geom3ToIndexedMesh uses twice measureEpsilon for boundary subdivisions;
  // snapping itself moves each coordinate by at most epsilon / 2.
  if (2 * measurements.measureEpsilon(geometry) > 0.001)
    throw new Error("Collision mesh boundary adjustment would exceed 0.001 mm")
  const prepared = geom3ToIndexedMesh(geometry)
  return validated({
    numProp: 3,
    vertProperties: prepared.positions,
    triVerts: prepared.indices,
  })
}
