import { StrictMode } from "react"
import { createRoot } from "react-dom/client"
import { PmPortFixture } from "./index"
import "./fixture.css"

const container = document.getElementById("root")
if (!container) throw new Error("Missing PM view port fixture root")
createRoot(container).render(
  <StrictMode>
    <PmPortFixture />
  </StrictMode>,
)
