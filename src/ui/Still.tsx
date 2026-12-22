import {useEffect, useRef} from "react";
import {useCast} from "../stage/cast";

/** A drawing that stays put, for people who asked for less motion. */
export function Still({draw}: {draw: (ctx: CanvasRenderingContext2D, width: number, height: number) => void}) {
  const canvas = useRef<HTMLCanvasElement>(null), moving = useCast() !== null;
  useEffect(() => {
    const c = canvas.current;
    if (!c) return;
    const k = Math.min(devicePixelRatio, 2), ctx = c.getContext("2d")!;
    c.width = c.clientWidth * k; c.height = c.clientHeight * k;
    ctx.scale(k, k); draw(ctx, c.clientWidth, c.clientHeight);
  }, [moving]);
  return moving ? null : <canvas className="still" ref={canvas} aria-hidden="true"/>;
}
