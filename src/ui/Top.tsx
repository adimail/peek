import {useCast} from "../stage/cast";

export const REPO = "https://github.com/adimail/peek";

export function Top() {
  const cast = useCast();
  return (
    <header className="top" ref={cast?.as("top")}>
      <a href="#start" className="mark" aria-label="peek, back to the start">
        <svg viewBox="0 0 32 32" aria-hidden="true"><path d="M3 16s5-9 13-9 13 9 13 9-5 9-13 9S3 16 3 16z" fill="none" stroke="currentColor" strokeWidth="1.8"/><circle cx="16" cy="16" r="4.6" fill="currentColor"/></svg>
      </a>
      <nav><a href="#film">Film</a><a href="#install">Install</a><a href={REPO}>GitHub</a></nav>
    </header>
  );
}
