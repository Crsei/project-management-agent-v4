/**
 * Agent Teams management and Team dispatch are hidden from the product UI for now.
 *
 * The /agent/teams route, Team definitions, and backend Run APIs stay available by
 * direct URL. This flag only removes visible entrypoints (navigation, menus, settings
 * links, run-board links, and the Team launch option); set it to true to restore them.
 */
export const AGENT_TEAMS_VISIBLE = false;
