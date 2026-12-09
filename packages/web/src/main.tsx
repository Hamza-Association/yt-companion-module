import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import { ThemeProvider } from "@/components/theme-provider";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { Announcer } from "./lib/announcer.js";
import { Boot } from "./boot/Boot.js";
import { listenForNewBuild } from "./lib/newBuild.js";

// A page chunk gone with an update reloads the tab once to get the new build (lib/newBuild.ts).
listenForNewBuild();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ThemeProvider>
      <TooltipProvider delayDuration={400}>
        <Boot />
        <Toaster position="bottom-center" />
        <Announcer />
      </TooltipProvider>
    </ThemeProvider>
  </StrictMode>,
);
