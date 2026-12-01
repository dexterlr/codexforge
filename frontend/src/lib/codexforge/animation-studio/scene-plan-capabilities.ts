import type { ScenePlanCapability } from "./scene-plan-contract";
/** Registered accepted adapter scopes, not service readiness or execution permission. */
export const SCENE_PLAN_REGISTERED_CAPABILITIES: readonly ScenePlanCapability[] = [
  { id: "blender", label: "Blender adapter", status: "implemented", operations: ["Inspect an eligible registered source", "Separately approve a material-colour native edit", "Qualified source-to-Take workflow"], limitation: "Existing controlled adapter only. Requires a configured local adapter, eligible source and separate explicit approval. Scene planning cannot create geometry, animate, execute code or render." },
  { id: "comfyui", label: "ComfyUI image and short-video adapters", status: "implemented", operations: ["Fixed local image creation", "Reference-based generative image variation", "Fixed short silent image-to-video workflow"], limitation: "Registered fixed workflows require their configured engines, models, allowances and separate approval. Readiness is not assumed. No precise-edit or continuity guarantee; no media generation from this planning control." },
  { id: "photoshop", label: "Photoshop", status: "not-connected", operations: [], limitation: "Integration is not connected. A suggested use requires separately approved setup and is not executable here." },
  { id: "unreal", label: "Unreal Engine", status: "not-connected", operations: [], limitation: "Integration is not connected. A suggested use requires separately approved setup and is not executable here." },
];
