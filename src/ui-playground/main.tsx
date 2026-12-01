import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "../index.css";
import "./theme.css";
import "./materials.css";
import "./control-plates.css";
import { Playground } from "./Playground";

const root = document.getElementById("root");
if (!root) throw new Error("Playground root missing");
createRoot(root).render(<StrictMode><Playground /></StrictMode>);
