import "./styles/app.css";
import { render } from "@solidjs/web";
import { RouterProvider } from "@tanstack/solid-router";
import { initFleetStore } from "./db/fleetStore";
import { router } from "./routes/router";

initFleetStore();

const root = document.getElementById("root");
if (root) {
  render(() => <RouterProvider router={router} />, root);
}
