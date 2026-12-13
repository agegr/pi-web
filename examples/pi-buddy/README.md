# Pi Buddy

An interactive Three.js Web Card for [Pi Web](https://github.com/agegr/pi-web) featuring a weathered repair robot at an overgrown railway station. The extension sends the card only a busy flag and an optional activity label. The animation uses scripted terminal text and never receives prompts, tool arguments, results or error details.

## Install

```sh
pi install npm:@agegr/pi-buddy
```

Or add `npm:@agegr/pi-buddy` in Pi Web under Settings › Plugins. Use one installation per session to avoid duplicate commands. The npm package includes the scene bundle and requires a browser with WebGL 2 for the 3D view.

In Pi Web, start a new chat or run `/reload` in an existing idle chat. Click **Pi Buddy** below the message box or run `/buddy` to open the station in a right-panel tab. Close the tab to dismiss it. The terminal CLI shows the status label as plain text. Run `/buddy` there for a text robot that closes with Esc.

## Install from this checkout

Run these commands from the Pi Web repository root.

```sh
cd examples/pi-buddy
npm ci
npm run bundle
pi install "$PWD"
```

Pi loads this local package in place. Keep the directory and `dist/buddy.mjs` available. After editing the scene, run `npm run bundle` here and reopen the tab. To uninstall, run `pi remove "$PWD"` from this directory.

## What triggers a reaction

| Pi event | Station |
| --- | --- |
| A run starts | The robot walks to the keyboard. The signal turns green and the computer lights up. |
| A tool runs | The robot types faster and the green light pulses until the last tool finishes. |
| The `ask_user` tool runs | The robot turns around, tilts its head and raises a hand under a question mark. Other prompts are not detected. |
| Context compaction | The computer shows an animated archive display. The bars are decorative. |
| The run finishes normally | The robot turns from the keyboard, puts a hand to its chest and bows once. |
| Pi ends the run with an error, or a standalone compaction fails | The robot drops its arms and shakes its head under an exclamation mark for 3.6 seconds. |
| The user stops a run | The robot returns to idle without bowing. |
| Two minutes on automatic idle | The robot sits on the platform for 20 seconds, stands up and resumes its walks. This cycle repeats until interrupted. A tap on an interactive object or a new run gets it back on its feet early. |

Pi's final run outcome controls the reaction, even after retries. A tool error alone does not trigger it. A normal finish does not verify the result of the user's task. The offline preview supports taps, manual controls and the idle timer.

While idle the robot alternates between two walks. It brushes the wildflowers and watches the seeds drift up, then takes a shorter walk to look along the tracks. Tap it anywhere to stop for a reaction. It starts its next stroll from that spot and heads back to the computer when Pi needs the keyboard. The walks are disabled when the browser requests reduced motion.

## Playing at the station

Try these while the robot is idle, using a mouse or a finger. The compact status shows what the robot is doing. Playing leaves automatic mode on and restarts the two-minute rest countdown.

| Gesture | Reaction |
| --- | --- |
| Tap the robot | The robot waves, gives a high five, straightens its scarf, tips its helmet, hops with both arms up or plays peekaboo. Each round of six taps shows all six reactions in a random order. |
| Hold the helmet and rub left or right | The robot closes its eyes and a heart appears. |
| Drag the helmet up or down | The torso extends or compresses while the boots stay planted. Release to let it spring back. |
| Tap the platform beside its feet | The robot walks there, looks around and stays nearby. Tap another spot to redirect it. The tracks are out of bounds. |
| Zoom out and tap the bench or clock | The robot sits beside the suitcase and swings its feet, or checks the time. Tap the bench again to stand up early. |
| Tap the large daisy near the signal or the enamel cup | The robot picks a flower and holds it out. Tap the flower or the robot within nine seconds to keep it. Otherwise it puts the flower back. |

In automatic mode the robot sometimes offers a flower or tilts its head with a sparkle above the helmet, inviting a rub. It can also ask for a rub after bowing at the end of a long run. Reduced motion disables unsolicited invitations. The cup holds up to three flowers until the card closes. A new Pi task interrupts play, keeping any flower already accepted. Gestures and gifts stay in the card and never send input to Pi.

## Controls

- The bottom bar highlights the current pose. After three seconds without interaction it shrinks to a live indicator showing the pose and whether Pi Buddy is following Pi (自动) or under manual control (手动). Move the pointer, tap the indicator or tab to a control to show the buttons again.
- Select a pose to preview it without affecting Pi. Sitting (坐下) and bowing (致意) play once and return to automatic control after 20 and 3 seconds respectively. Other poses stay selected until you choose 自动 or a new run starts. Reduced motion skips automatic sitting and bowing.
- Drag to orbit, scroll or pinch to zoom, and tap the robot to say hello. Zoom out to see the station clock, waiting bench and freight crates. The magnifier toggles between the workbench close-up and the default framing.
- The station clock shows the device's local time and updates every minute, regardless of the scene lighting.
- Tap the computer or keyboard for five seconds of typing while Pi is idle. This makes no model call. Tap the signal to blink the lamps. Tap the daytime butterfly to call it to the helmet or send it flying again.
- The sun and moon change the lighting. At night a work lamp lights the desk, fireflies drift above the grass and the CRT lights the robot as it types.
- After 24 seconds of uninterrupted idle the view starts a slow orbit of less than one degree. Dragging, zooming or using the magnifier stops the drift. Reset restores the camera, exits inspection and restarts the idle countdown. Reduced motion disables the drift.
- The nine dots cycle through Gaussian centers, surface normals, lighting on neutral materials, and the finished scene.

The CRT types a fictional station log in time with the robot's hands. Each shift shuffles 18 kinds of commands and generates new train numbers, times and readings. Replies scroll up the glass. Tool activity speeds up the same feed. Walking away or switching to the archive animation pauses it, so the next visit resumes where the robot left off. None of the displayed commands run.

## Development

Open `dist/preview.html` in a browser with WebGL 2 to preview the bundled scene offline. With the repository dependencies installed, run `npm test` here to check the command and panel lifecycle against Pi Web with a simulated provider.

## Rendering

The station combines solid meshes for the robot, equipment and tracks with procedurally generated 3D Gaussian splats for vegetation and weathering. Paint wear moves with the helmet and waist, and loose threads follow the edges of the scarf. The point view isolates these splats. No captured point cloud or external scene files are required.

`src/splats.js` projects each Gaussian's covariance onto the orthographic camera plane and uses stochastic coverage for depth testing against the meshes. The shadow map and the light shafts share a moving canopy. Gusts travel across the meadow and move the hanging cables. The red scarf ripples in the wind and trails behind the robot as it walks. A butterfly lands on the moving helmet. `src/shading.js` uses the depth buffer to soften the near rails and distant canopy before adding grain and color quantization. The card caps rendering at 30 fps and pauses while offscreen.
