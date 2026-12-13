import { random } from "./shapes.js";

// A fictional shift at station 07. Deal each batch without replacement,
// varying the section, service, timetable and readings on the next pass.
function* timetable() {
  const rng = random(7329);
  const number = (n) => String(n).padStart(2, "0");
  const time = (minutes) => number(Math.floor(minutes / 60) % 24) + ":" + number(minutes % 60);
  const stops = ["PINE", "LAKE", "MILL", "HILL", "PORT", "WEST", "VALE", "GLEN"];
  const recent = [];
  for (let shift = 0; ; shift++) {
    const id = number(((shift * 13 + 6) % 99) + 1);
    const train = "R" + (110 + ((shift * 37 + 16) % 890));
    const next = stops[shift % stops.length];
    const minutes = 361 + shift * 17;
    const track = 1 + (shift % 4);
    const jobs = [
      [`route ${train}`, `07 -> ${next}`, `VIA TRACK ${track}`],
      [`clock -s ${id}`, time(minutes) + " LOCAL", "SYNC OK"],
      [`read log.${id}`, time(minutes - 4) + " IN", time(minutes - 2) + " CLEAR"],
      [`list ${train}`, "MAIL + COACH", `${5 + (shift % 7)} CARS`],
      [`test bell ${id}`, "LOW / HIGH", "CHIME OK"],
      [`scan line-${id}`, "A ----+---- B", "LINE CLEAR"],
      [`power ${id}`, (23.6 + rng()).toFixed(2) + " V"],
      [`trace ${train}`, `BLOCK ${id}`, "--o-----o===>", `ETA ${time(minutes + 8)}`],
      [`tune rx${id}`, (120 + rng() * 8).toFixed(1) + " KHZ", "LOCKED"],
      [`print ${train}`, next + " EXPRESS", "TICKET #" + id],
      [`relay ${id} -t`, "[*..*]  [**.]", "CONTACT OK"],
      [`mail ${train}`, "BAG " + id, "SEALED"],
      [`wind ${id}`, `${next} RIDGE`, (rng() * 6).toFixed(1) + " M/S"],
      [
        `board ${train}`,
        `${time(minutes + 10)} ${next}`,
        `${time(minutes + 45)} ${stops[(shift + 1) % stops.length]}`,
        "GATE 0" + track,
      ],
      [`map ${id}`, "  +---+   N", "==+===+===", "  |   +---"],
      [`axles ${id}`, `${20 + (shift % 7) * 4} COUNTED`],
      [`lamp -v ${id}`, "R:1 Y:1 G:1", "LENSES OK"],
      [`copy ${train}`, `TAPE ${id}`, "[##########]", "WRITE OK"],
    ];
    // Keep the last few command types out of the next batch's opening lines.
    const remaining = [...jobs.keys()];
    while (remaining.length) {
      const choices = remaining.filter((i) => !recent.includes(i));
      const index = choices[Math.floor(rng() * choices.length)];
      remaining.splice(remaining.indexOf(index), 1);
      recent.push(index);
      if (recent.length > 6) recent.shift();
      yield jobs[index];
    }
  }
}

export function teletype() {
  const jobs = timetable();
  // One extra line above the glass keeps the top edge continuous during a scroll.
  const lines = ["", "$ link rail-07", "> PORT 3 READY", "> RX 128.5 KHZ", "> LINK OK", "$ "];
  let [command, ...output] = jobs.next().value;
  let previous,
    scrolledAt = -1;
  return (t, keys) => {
    if (keys === undefined) {
      previous = undefined;
      scrolledAt = -1;
      return;
    }
    // The hands alternate at the two extrema of sin(keys). Rebase after
    // walking away or archiving, without replaying those missing strokes.
    const stroke = Math.floor(keys / Math.PI + 0.5);
    if (previous !== undefined && stroke !== previous) {
      if (command) {
        lines[lines.length - 1] += command[0];
        command = command.slice(1);
      } else {
        lines.shift();
        if (output.length) lines.push("> " + output.shift());
        else {
          [command, ...output] = jobs.next().value;
          lines.push("$ ");
        }
        scrolledAt = t;
      }
    }
    previous = stroke;
    return { lines, offset: Math.max(0, 1 - (t - scrolledAt) / 0.132) ** 2 };
  };
}
