# Pi Buddy

An interactive Three.js Web Card featuring a weathered repair robot at an overgrown railway station. In Pi Web the station follows the current agent run. The card gets only a busy flag and makes no model calls.

## Install from this checkout

Run these commands from the Pi Web repository root.

```sh
cd examples/pi-buddy
npm ci
npm run bundle
pi install "$PWD"
```

In Pi Web, run `/buddy` in a new chat or run `/reload` first in an existing idle chat. The station opens in a right-panel tab. Close the tab to dismiss it. The terminal CLI shows a text robot that closes with Esc.

Pi loads this local package in place. Keep the directory and `dist/buddy.mjs` available. After editing the scene, run `npm run bundle` here and reopen the tab. To uninstall, run `pi remove "$PWD"` from this directory.

With the panel open, an agent run makes the robot walk to the keyboard. The railway signal turns green and the computer lights up. The robot returns to idle once the run settles, including after a stop. Choosing a pose manually overrides the current run until the next one. The offline preview uses manual controls.

While idle the robot alternates between two walks. It brushes the wildflowers and watches the seeds drift up, then takes a shorter walk to look along the tracks. Tapping its head pauses the walk for a wave. A new run interrupts either walk at its current position. The walks are disabled when the browser requests reduced motion.

## Controls

- The controls fade after three seconds of inactivity. Move the pointer, touch the scene or tab to a control to show them again.
- Drag to orbit, scroll or pinch to zoom, and tap the robot's head to say hello.
- Use the bottom row to idle, walk to the terminal and type, doze, or celebrate. The station computer only displays its amber terminal while the robot types.
- The sun and moon change the lighting. The magnifier toggles a close-up. Reset restores the camera and exits inspection mode.
- The nine dots cycle through Gaussian centers, surface normals, lighting on neutral materials, and the finished scene.

## Development

Open `dist/preview.html` in a browser with WebGL 2 to preview the bundled scene offline. With the repository dependencies installed, run `npm test` here to check the command and panel lifecycle against Pi Web with a simulated provider.

## Rendering

The station combines solid meshes for the robot, equipment and tracks with procedurally generated 3D Gaussian splats for vegetation and weathering. The point view isolates these splats. No captured point cloud or external scene files are required.

`src/splats.js` projects each Gaussian's covariance onto the orthographic camera plane and uses stochastic coverage for depth testing against the meshes. The shadow map and the light shafts share a moving canopy. The red scarf ripples in the wind and trails behind the robot as it walks. A butterfly lands on the moving helmet. `src/shading.js` adds contact shadows, bloom, grain and color quantization. The card caps rendering at 30 fps and pauses while offscreen.
