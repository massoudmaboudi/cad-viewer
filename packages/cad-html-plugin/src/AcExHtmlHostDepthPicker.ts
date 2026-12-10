import * as THREE from 'three'

/** Result of an opt-in GPU depth pick against an HTML viewer mesh. */
export interface AcExHtmlHostDepthPickResult {
  x: number
  y: number
  z: number
}

/** GPU resources and scene used for host cursor depth picking. */
export interface AcExHtmlHostDepthPickerOptions {
  renderer: THREE.WebGLRenderer
  scene: THREE.Scene
  modelRoot: THREE.Group
}

/** Lazily used depth picker for the active 3D model view. */
export interface AcExHtmlHostDepthPicker {
  pick: (
    camera: THREE.OrthographicCamera,
    clientX: number,
    clientY: number
  ) => AcExHtmlHostDepthPickResult | null
  dispose: () => void
}

function createDepthMaterial(source: THREE.Material): THREE.MeshDepthMaterial {
  const material = new THREE.MeshDepthMaterial({
    depthPacking: THREE.RGBADepthPacking
  })
  material.visible = source.visible
  material.side = source.side
  material.alphaTest = source.alphaTest
  material.alphaHash = source.alphaHash
  material.clippingPlanes = source.clippingPlanes
  material.clipIntersection = source.clipIntersection
  material.clipShadows = source.clipShadows
  const textured = source as THREE.Material & {
    map?: THREE.Texture | null
    alphaMap?: THREE.Texture | null
  }
  material.map = textured.map ?? null
  material.alphaMap = textured.alphaMap ?? null
  return material
}

function unpackDepth(pixel: Uint8Array): number {
  const red = pixel[0]! / 255
  const green = pixel[1]! / 255
  const blue = pixel[2]! / 255
  const alpha = pixel[3]! / 255
  return (
    red * (255 / 256) +
    green * (255 / 256 ** 2) +
    blue * (255 / 256 ** 3) +
    alpha / 256 ** 3
  )
}

/**
 * Renders one cursor pixel into a private color/depth target and unprojects
 * the packed depth. The pass reads GPU buffers directly, so it remains usable
 * after the viewer releases CPU geometry arrays.
 */
export function acexHtmlCreateHostDepthPicker(
  options: AcExHtmlHostDepthPickerOptions
): AcExHtmlHostDepthPicker {
  const { renderer, scene, modelRoot } = options
  const target = new THREE.WebGLRenderTarget(1, 1, {
    format: THREE.RGBAFormat,
    type: THREE.UnsignedByteType,
    minFilter: THREE.NearestFilter,
    magFilter: THREE.NearestFilter,
    depthBuffer: true,
    stencilBuffer: false
  })
  target.texture.colorSpace = THREE.NoColorSpace
  target.texture.generateMipmaps = false

  const pixel = new Uint8Array(4)
  const drawingBufferSize = new THREE.Vector2()
  const depthMaterials = new Map<THREE.Material, THREE.MeshDepthMaterial>()
  const pickCamera = new THREE.OrthographicCamera()
  let disposed = false

  const getDepthMaterial = (source: THREE.Material) => {
    let material = depthMaterials.get(source)
    if (!material) {
      material = createDepthMaterial(source)
      depthMaterials.set(source, material)
    }
    return material
  }

  return {
    pick: (camera, clientX, clientY) => {
      if (disposed) return null
      const rect = renderer.domElement.getBoundingClientRect()
      if (
        rect.width <= 0 ||
        rect.height <= 0 ||
        clientX < rect.left ||
        clientX > rect.right ||
        clientY < rect.top ||
        clientY > rect.bottom
      ) {
        return null
      }

      renderer.getDrawingBufferSize(drawingBufferSize)
      const width = Math.floor(drawingBufferSize.x)
      const height = Math.floor(drawingBufferSize.y)
      if (width <= 0 || height <= 0) return null
      const pixelX = Math.min(
        width - 1,
        Math.floor(((clientX - rect.left) / rect.width) * width)
      )
      const pixelY = Math.min(
        height - 1,
        Math.floor(((clientY - rect.top) / rect.height) * height)
      )
      pickCamera.copy(camera)
      pickCamera.setViewOffset(width, height, pixelX, pixelY, 1, 1)
      pickCamera.updateMatrixWorld(true)

      const restoredVisibility: Array<[THREE.Object3D, boolean]> = []
      const restoredMaterials: Array<
        [THREE.Mesh, THREE.Material | THREE.Material[]]
      > = []
      const previousTarget = renderer.getRenderTarget()
      const previousViewport = renderer.getViewport(new THREE.Vector4())
      const previousScissor = renderer.getScissor(new THREE.Vector4())
      const previousScissorTest = renderer.getScissorTest()
      const previousClearColor = renderer.getClearColor(new THREE.Color())
      const previousClearAlpha = renderer.getClearAlpha()
      const previousAutoClear = renderer.autoClear
      const previousBackground = scene.background
      try {
        for (const child of scene.children) {
          if (child === modelRoot) continue
          restoredVisibility.push([child, child.visible])
          child.visible = false
        }
        modelRoot.traverse(object => {
          if (object.type === 'Group' || object === modelRoot) return
          if (object.type === 'Mesh') {
            const mesh = object as THREE.Mesh
            const source = mesh.material
            restoredMaterials.push([mesh, source])
            mesh.material = Array.isArray(source)
              ? source.map(getDepthMaterial)
              : getDepthMaterial(source)
            return
          }
          restoredVisibility.push([object, object.visible])
          object.visible = false
        })
        scene.background = null
        renderer.autoClear = false
        renderer.setClearColor(0x000000, 0)
        renderer.setRenderTarget(target)
        renderer.setViewport(0, 0, 1, 1)
        renderer.setScissorTest(false)
        renderer.clear(true, true, true)
        renderer.render(scene, pickCamera)
        renderer.readRenderTargetPixels(target, 0, 0, 1, 1, pixel)
      } finally {
        scene.background = previousBackground
        renderer.setRenderTarget(previousTarget)
        renderer.setViewport(previousViewport)
        renderer.setScissor(previousScissor)
        renderer.setScissorTest(previousScissorTest)
        renderer.setClearColor(previousClearColor, previousClearAlpha)
        renderer.autoClear = previousAutoClear
        for (const [mesh, material] of restoredMaterials) {
          mesh.material = material
        }
        for (const [object, visible] of restoredVisibility) {
          object.visible = visible
        }
      }

      if (pixel.every(channel => channel === 0)) return null
      const depth = unpackDepth(pixel)
      if (!Number.isFinite(depth) || depth <= 0 || depth >= 1) return null
      const point = new THREE.Vector3(0, 0, depth * 2 - 1).unproject(pickCamera)
      if (![point.x, point.y, point.z].every(Number.isFinite)) return null
      return { x: point.x, y: point.y, z: point.z }
    },
    dispose: () => {
      if (disposed) return
      disposed = true
      target.dispose()
      for (const material of depthMaterials.values()) material.dispose()
      depthMaterials.clear()
    }
  }
}
