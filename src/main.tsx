import {StrictMode} from "react";
import {createRoot} from "react-dom/client";
import "@fontsource-variable/instrument-sans";
import "@fontsource-variable/jetbrains-mono";
import "lenis/dist/lenis.css";
import {App} from "./App";
import "./style.css";

createRoot(document.getElementById("root")!).render(<StrictMode><App/></StrictMode>);
