import * as T from "three";

// Orthographic depth is linear. Sample opposite pairs so a flat, sloping surface
// cancels out while small gaps between objects pick up soft contact shade.
// March from the visible surface toward the camera. At each point trace
// back along the sun to the same perforated canopy used by the shadow pass.
// The second channel of the half-size AO buffer stores the scattered light.
const occlusion = `
  uniform mat4 eyeToWorld;
  uniform vec3 sunlight;
  uniform vec2 canopyCenter;
  uniform sampler2D leaves;
  uniform float daylight, eyeNear;
  float shafts(float z, float jitter) {
    vec3 eye = vec3((vUv - 0.5) / unit, -z * range - eyeNear);
    vec3 p = (eyeToWorld * vec4(eye,1.)).xyz;
    vec3 ray = eyeToWorld[2].xyz;
    float light = 0.0;
    for(int i=0;i<20;i++){
      vec3 sampleAt = p + ray * (float(i)+jitter) * 0.34;
      vec2 shade = sampleAt.xz + (8.-sampleAt.y)*sunlight.xz - canopyCenter;
      float gap = 1.0 - textureLod(leaves, 0.5 + shade * vec2(1.,-1.) / 24., 1.75).a;
      float density = (1.-smoothstep(3.0,6.1, sampleAt.y)) *
        (1.-smoothstep(1.85,5.9, length(sampleAt.xz-vec2(0.5,0.0))));
      vec2 slot=shade+canopyCenter-8.*sunlight.xz;
      float across=slot.x-0.48*slot.y;
      float rayBands=1.0-smoothstep(0.072,0.315,abs(across+0.152));
      rayBands+=0.48*(1.0-smoothstep(0.03,0.16,abs(across+0.642)));
      rayBands+=0.81*(1.0-smoothstep(0.065,0.463,abs(across+1.765)));
      light += gap*density*(0.55+1.75*rayBands);
    }
    return light * 0.05;
  }

  float horizon(vec2 uv, float z, float radius) {
    float dz = (z - texture2D(depth, uv).x) * range;
    return dz * inversesqrt(radius * radius + dz * dz) * (1.0 - smoothstep(0.08, 0.61, dz));
  }
  void main() {
    float z = texture2D(depth, vUv).x;
    float shade = 0.0, haze = 0.0;
    if (z < 1.0) {
      float jitter = fract(52.982 * fract(dot(gl_FragCoord.xy, vec2(0.06711, 0.005837))));
      if (daylight>0.0) haze=shafts(z,jitter);
      for (int i = 0; i < 9; i++) {
        float u = (float(i) + jitter) / 9.0;
        float r = 0.027 + 0.318 * u * u;
        float a = float(i) * 1.94161 + jitter * 3.1416;
        vec2 d = unit * r * vec2(cos(a), sin(a));
        shade += max(0.0, horizon(vUv+d, z, r) + horizon(vUv-d, z, r) - 0.062);
      }
    }
    gl_FragColor = vec4(shade / 13.0, haze, 0.0, 1.0);
  }`;

// Keep the station in focus and soften only the near rails and far trees.
// Reuse the bloom samples for the circle of confusion before adding grain.
const combine = `
  uniform float eyeNear;
  float ordered(vec2 pos) {
    vec2 p=mod(floor(pos),2.);
    return 2.*mod(p.x+p.y,2.)+p.y;
  }

  void main() {
    vec4 paint = texture2D(source, vUv);
    float z = texture2D(depth, vUv).x;
    if (z < 1.0) {
      float total = 0.0, shade = 0.0;
      for (int i = -1; i <= 1; i++) {
        for (int j = -1; j <= 1; j++) {
          vec2 offset = vec2(i, j) * stepSize;
          float dz = (texture2D(depth, vUv+offset).x - z) * range;
          float weight = 1.0 / (1.0 + dz*dz*950.0);
          shade += texture2D(ao, vUv+offset).r * weight;
          total += weight;
        }
      }
      paint.rgb *= exp(-shade / total * vec3(0.61, 0.937, 1.155) * 1.57);
    }
    float distanceToEye = eyeNear + z * range;
    float foreground = 1. - smoothstep(13.6, 16.75, distanceToEye);
    float background = smoothstep(20.9, 25.9, distanceToEye);
    float defocus = max(foreground, background * 0.71);
    vec3 blur = vec3(0.);
    vec3 glow = vec3(0.);
    for (int j=0;j<12;j++) {
      float phase = float(j)*2.39996;
      vec2 dir = vec2(cos(phase),sin(phase));
      vec2 tap = dir * sqrt((float(j)+0.5)/12.) * mix(1.92,1.05,defocus);
      vec3 light = texture2D(source,vUv + tap*stepSize).rgb;
      glow += max(vec3(0.), light-0.54);
      blur += light;
    }
    paint.rgb = mix(paint.rgb, blur / 12., defocus * 0.79);
    gl_FragColor = vec4(paint.rgb / max(0.001, paint.a), paint.a);
    #include <colorspace_fragment>
    vec3 rgb = gl_FragColor.rgb;
    vec3 neighbors = vec3(0.);
    for (int i=0;i<4;i++) {
      vec2 axis=vec2(i%2,i/2);
      vec2 tap = (axis*2.-1.) * stepSize * 0.34;
      neighbors+=texture2D(source,vUv + tap).rgb;
    }
    rgb=mix(rgb,sqrt(neighbors * 0.25),0.078);
    rgb+=glow*0.018;
    float gray=dot(rgb,vec3(0.24,0.635,0.125));
    rgb=mix(vec3(gray),rgb,0.735);
    rgb=rgb*vec3(1.015,1.005,0.919)+vec3(0.012,0.049,0.053);
    float shafts = texture2D(ao,vUv).g;
    rgb+=vec3(0.385,0.322,0.19)*shafts*(1.0-gray*0.74);
    float dotPattern = (ordered(gl_FragCoord.xy)*4.+ordered(gl_FragCoord.xy*0.5)+0.5)/16.-0.5;
    float grain = fract(52.982*fract(dot(gl_FragCoord.xy,vec2(0.06711,0.005837))))-0.5;
    float vignette=1.-1.12*dot(vUv-0.5,vUv-0.5);
    rgb*=vignette;
    rgb+=dotPattern*0.036+grain*0.027;
    gl_FragColor.rgb=floor(rgb*31.+0.5)/31.;
    gl_FragColor.rgb *= paint.a;
  }`;

export function contactShading(renderer, camera) {
  const target = new T.WebGLRenderTarget(1, 1, {
    samples: 0,
    colorSpace: T.SRGBColorSpace,
    depthTexture: new T.DepthTexture(1, 1),
  });
  const shadows = new T.WebGLRenderTarget(1, 1, { depthBuffer: false, format: T.RGFormat });
  const unit = new T.Vector2();
  const step = new T.Vector2();
  const quad = new T.PlaneGeometry(2, 2);
  function pass(fragment) {
    const screen = new T.Mesh(
      quad,
      new T.ShaderMaterial({
        uniforms: {
          source: { value: target.texture },
          depth: { value: target.depthTexture },
          ao: { value: shadows.texture },
          range: { value: camera.far - camera.near },
          unit: { value: unit },
          stepSize: { value: step },
        },
        vertexShader: `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = vec4(position.xy, 0.0, 1.0);
        }`,
        fragmentShader: `
        varying vec2 vUv;
        uniform sampler2D source, depth, ao;
        uniform float range;
        uniform vec2 unit, stepSize;
        ${fragment}`,
        depthWrite: false,
        depthTest: false,
      }),
    );
    screen.frustumCulled = false;
    return screen;
  }
  const contact = pass(occlusion);
  const output = pass(combine);
  const atmosphere = {
    eyeToWorld: { value: camera.matrixWorld },
    sunlight: { value: new T.Vector3() },
    canopyCenter: { value: new T.Vector2() },
    leaves: { value: null },
    eyeNear: { value: camera.near },
    daylight: { value: 0 },
  };
  Object.assign(contact.material.uniforms, atmosphere);
  output.material.uniforms.eyeNear = atmosphere.eyeNear;
  return {
    resize() {
      target.setSize(renderer.domElement.width, renderer.domElement.height);
      shadows.setSize(Math.ceil(target.width / 2), Math.ceil(target.height / 2));
      step.set(1.25 / shadows.width, 1.25 / shadows.height);
    },
    draw(scene, debug, canopy, sun) {
      if (debug) {
        renderer.render(scene, camera);
        return;
      }
      unit.set(camera.zoom / (camera.right - camera.left), camera.zoom / 2);
      renderer.setRenderTarget(target);
      renderer.render(scene, camera);
      atmosphere.leaves.value = canopy.material.map;
      atmosphere.canopyCenter.value.set(canopy.position.x, canopy.position.z);
      atmosphere.sunlight.value.copy(sun.position).divideScalar(sun.position.y);
      atmosphere.daylight.value = sun.intensity > 2 ? 1 : 0;
      renderer.setRenderTarget(shadows);
      renderer.render(contact, camera);
      renderer.setRenderTarget(null);
      renderer.render(output, camera);
    },
    dispose() {
      target.dispose();
      shadows.dispose();
      contact.material.dispose();
      output.material.dispose();
      quad.dispose();
    },
  };
}
