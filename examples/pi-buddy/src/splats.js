import * as T from "three";

export function splatUniforms() {
  return {
    fieldTime: { value: 0 },
    fieldView: { value: 0 },
    pitchSize: { value: 0.013 },
    brush: { value: new T.Vector3(0, 2, 0) },
    daylight: { value: 1 },
  };
}

// Each instance stores a Gaussian in object space. The major axis and surface
// normal give an orthogonal frame for the three standard deviations. For an
// orthographic camera the projection is linear everywhere in the scene.
const varyings = `
  uniform float fieldTime, fieldView;
  varying vec2 gaussianUV;
  varying vec3 albedo;
  varying float seed;
`;
const projection = `
  vec3 transformed = center;
  vec3 stem = axis;
  if (wind > 0.) {
    float phase = 1.33 * center.x + 1.62 * center.z + 0.55 * center.y;
    float flutter = sin(fieldTime * 1.44 + phase) + 0.43 * sin(fieldTime * 2.53 - phase * 1.42);
    float crest = cos(fieldTime * 0.69 - 0.16 * center.x + 0.37 * center.z);
    float gust = smoothstep(0.59, 1., crest);
    vec2 sway = vec2(0.27,-1.0) * wind * (0.65 + flutter * 0.6 + gust * (1.55 + flutter * 0.45));
    transformed.xz += sway;
    if (center.y < 1.1 && axis.y > 0.04) stem.xz += sway * 0.72;
  }
  // Bend stems away from the moving claw. The displacement grows from zero
  // at ground level, tilting the long axis while the roots stay put.
  if (brush.y < 0.52 && wind > 0. && center.y < 1.1) {
    vec2 delta = transformed.xz - brush.xz;
    float contact = (1. - smoothstep(0.12, 0.51, length(delta))) *
                    (1. - smoothstep(0.18, 0.52, brush.y));
    vec2 lean = (delta + vec2(0.0, 0.104)) * 3.1 * contact;
    vec3 bend = normalize(vec3(lean.x,1.,lean.y)) - vec3(0.,1.,0.);
    transformed += bend * max(0.,center.y - 0.021);
    stem += bend * axis.y;
  }
  seed = dot(center,vec3(43.3,91.7,31.1));
  albedo = pigment;
  // Columns of B are the principal axes, transformed into view space.
  vec3 b = normalize(cross(up,stem));
  vec3 n = normalize(cross(stem,b));
  mat3 B = mat3(modelViewMatrix) * mat3(stem, b * radii.x, n * radii.y);
  mat3 covariance = B * transpose(B);
  // Cholesky factor of the projected covariance. Retain the conditional
  // depth slope so tilted leaves can intersect each other and solid meshes.
  float pixel = pitchSize;
  float a = sqrt(covariance[0][0] + pixel*pixel*0.16);
  float c = covariance[0][1] / a;
  float d = sqrt(max(0.0,covariance[1][1] - c*c) + pixel*pixel*0.16);
  float e = covariance[0][2] / a;
  float f = (covariance[1][2]-e*c)/d;
  gaussianUV = position.xy * 2.45;
  vec3 offset = vec3(a,c,e)*gaussianUV.x + vec3(0.,d,f)*gaussianUV.y;
  if(fieldView == 1.0) offset = vec3(position.xy * pixel * 0.65,0.0);
  transformed += transpose(mat3(modelViewMatrix)) * offset;
`;

const opacity = `
  diffuseColor.rgb = fieldView==3. ? vec3(0.56) : albedo;
  float q = dot(gaussianUV,gaussianUV);
  if(fieldView!=1.0){
    // Stochastic coverage lets the ordinary depth buffer compose moving
    // splats with the railway and character, without a CPU sort each frame.
    float threshold = fract(52.982 * fract(dot(gl_FragCoord.xy,vec2(0.06711,0.005837)) + seed));
    if (q > 6.0 || exp(-0.5*q) < 0.165 + threshold*0.446) discard;
  }
`;

export function makeSplats(parent, uniforms) {
  const data = { center: [], axis: [], radii: [], up: [], pigment: [], wind: [] };
  const color = new T.Color();
  function add(x, y, z, dx, dy, dz, width, depth, paint, ambient = 1, wind = 0, nx = 0.18, ny = 1, nz = 0.16) {
    data.center.push(x, y, z);
    data.axis.push(dx, dy, dz);
    data.radii.push(width, depth);
    data.up.push(nx, ny, nz);
    color.set(paint).multiplyScalar(ambient).toArray(data.pigment, data.pigment.length);
    data.wind.push(wind);
  }
  function finish() {
    const geometry = new T.InstancedBufferGeometry();
    const quad = new T.PlaneGeometry(2, 2);
    geometry.index = quad.index;
    geometry.setAttribute("position", quad.attributes.position);
    geometry.setAttribute("normal", quad.attributes.normal);
    for (const [key, values] of Object.entries(data)) {
      const size = key === "radii" ? 2 : key === "wind" ? 1 : 3;
      geometry.setAttribute(key, new T.InstancedBufferAttribute(new Float32Array(values), size));
    }
    geometry.instanceCount = data.wind.length;
    const material = new T.MeshLambertMaterial();
    material.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, uniforms);
      shader.vertexShader =
        varyings +
        `
        attribute vec3 center, axis, up, pigment;
        attribute vec2 radii;
        attribute float wind;
        uniform float pitchSize;
        uniform vec3 brush;
      ` +
        shader.vertexShader
          .replace("#include <beginnormal_vertex>", "vec3 objectNormal = normalize(up);")
          .replace("#include <begin_vertex>", projection);
      shader.fragmentShader =
        varyings +
        shader.fragmentShader.replace("#include <map_fragment>", opacity).replace(
          "#include <opaque_fragment>",
          `
          if(fieldView==1.) outgoingLight = albedo*1.43;
          if(fieldView==2.) outgoingLight = pow(normal*0.5+0.5,vec3(2.2));
          #include <opaque_fragment>
        `,
        );
    };
    const cloud = new T.Mesh(geometry, material);
    cloud.userData.splats = true;
    cloud.raycast = () => {};
    cloud.frustumCulled = false;
    cloud.receiveShadow = true;
    parent.add(cloud);
    return cloud;
  }
  return { add, finish };
}

// Show the splat centers on their own, or inspect the lighting normals on
// both the field and the hard-surface parts of the scene.
export function survey(world, uniforms) {
  const normal = new T.MeshNormalMaterial();
  const clay = new T.MeshLambertMaterial({ color: 0xc5c5c5 });
  clay.onBeforeCompile = (shader) => {
    // Ignore individual paint colors stored on the box instances.
    shader.fragmentShader = shader.fragmentShader.replace("#include <color_fragment>", "");
  };
  const surfaces = [];
  world.traverse((node) => {
    if ((node.isMesh || node.isSprite || node.isPoints) && !node.userData.splats) surfaces.push({ node, paint: node.material });
  });
  const hidden = new T.MeshBasicMaterial({ visible: false });
  const background = world.background;
  return {
    select(view) {
      uniforms.fieldView.value = view;
      world.background = view ? new T.Color(0x071011) : background;
      for (const { node, paint } of surfaces) {
        if (view === 0 || paint.colorWrite === false) node.material = paint;
        else if (!node.isMesh || view === 1 || !paint.depthWrite) node.material = hidden;
        else node.material = view === 2 ? normal : clay;
      }
    },
    dispose() {
      this.select(0);
      normal.dispose();
      clay.dispose();
      hidden.dispose();
    },
  };
}
