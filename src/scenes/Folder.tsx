import before from "../assets/before.webp";
import dark from "../assets/dark.webp";
import readme from "../assets/readme.webp";
import shell from "../assets/shell.webp";
import sound from "../assets/sound.webp";
import table from "../assets/table.webp";
import {Say, useCast} from "../stage/cast";

// In the order the ball visits them; see STOPS in the timeline.
const SCREENS = [
  [shell, "peek showing a 3D seashell next to a list of files"], [table, "The same window showing a CSV file as a table"],
  [sound, "The same window playing a sound"], [before, "A README with a diagram"],
  [readme, "The same README, a moment after a tip was added in an editor"], [dark, "The same README in the dark theme"]];

export function Folder() {
  const cast = useCast();
  return (
    <section className="scene folder">
      <div className="lines">
        <Say cue={[10.22, 10.5, 12.46, 12.62]}>The whole folder in one window</Say>
        <Say cue={[12.66, 12.9, 13.22, 13.34]}>Save, and it updates</Say>
        <Say cue={[13.38, 13.58, 13.76, 13.9]}>Light or dark</Say>
      </div>
      <figure className="window" ref={cast?.as("window")}>
        {SCREENS.map(([src, alt]) => <img key={src} src={src} alt={alt} width={1920} height={1216} decoding="async"/>)}
      </figure>
    </section>
  );
}
