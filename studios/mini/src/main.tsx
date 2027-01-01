import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "@fontsource-variable/inter";
import "./theme.css";
import { TooltipProvider } from "@/components/ui/tooltip";
import { App } from "./App.tsx";
import { start } from "./store.ts";

// Inside the Mac app the window buttons sit on our top bar, which also has to move the window.
const shell = (window as { ima2Desktop?: { platform?: string } }).ima2Desktop?.platform;
if (shell) document.documentElement.dataset.shell = shell;

start();
createRoot(document.getElementById("root")!).render(<StrictMode><TooltipProvider delay={400}><App /></TooltipProvider></StrictMode>);
