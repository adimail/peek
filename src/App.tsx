import {useEffect, useState, useSyncExternalStore} from "react";
import {Eye} from "./scenes/Eye";
import {Folder} from "./scenes/Folder";
import {Hero} from "./scenes/Hero";
import {Kinds} from "./scenes/Kinds";
import {Long} from "./scenes/Long";
import {Network} from "./scenes/Network";
import {Share} from "./scenes/Share";
import {Film} from "./sections/Film";
import {Install} from "./sections/Install";
import {Cast, CastProvider} from "./stage/cast";
import {REPO, Top} from "./ui/Top";

const calmer = matchMedia("(prefers-reduced-motion: reduce)");
const listen = (change: () => void) => { calmer.addEventListener("change", change); return () => calmer.removeEventListener("change", change); };

export function App() {
  const calm = useSyncExternalStore(listen, () => calmer.matches);
  return calm ? <Page cast={null}/> : <Moving/>;
}

function Moving() {
  const [cast] = useState(() => new Cast()), [failed, setFailed] = useState(false);
  useEffect(() => {
    let stop: (() => void) | undefined, gone = false;
    import("./stage/roll").then(({roll}) => { if (!gone) stop = roll(cast); }).catch(error => { console.error(error); setFailed(true); }); // no WebGL, or no connection
    return () => { gone = true; stop?.(); };
  }, [cast]);
  return <Page key={String(failed)} cast={failed ? null : cast}/>;
}

/** One long shot on a stage that stays in view while you scroll, then the film and how to install. */
function Page({cast}: {cast: Cast | null}) {
  return (
    <CastProvider value={cast}>
      <div className={cast ? "live" : "calm"}>
        <Top/>
        <main>
          <div className="shot" id="start" ref={cast?.as("shot")}>
            <div className="stage" ref={cast?.as("stage")}>
              {cast && <><div className="ground" ref={cast.as("ground")}/><canvas className="under" ref={cast.as("under")} aria-hidden="true"/><div className="space" ref={cast.as("space")} aria-hidden="true"/></>}
              <Hero/><Eye/><Kinds/><Folder/><Long/><Share/><Network/>
            </div>
          </div>
          <Film/>
          <Install/>
        </main>
        <footer><p>Free and open source, under the MIT license.</p><a href={REPO}>github.com/adimail/peek</a></footer>
        {cast && <canvas className="over" ref={cast.as("over")} aria-hidden="true"/>}
      </div>
    </CastProvider>
  );
}
