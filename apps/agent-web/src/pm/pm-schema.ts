/**
 * Only the workflow lookup Agent automation needs from the PM HTTP config.
 * This is a local projection of the versioned HTTP response; it is not a PM
 * schema authority and does not validate or decide transitions.
 */
export type WorkflowState = { id: string; label?: string; category: string };
export type WorkflowDefinition = { states: WorkflowState[] };
export type ProtocolConfiguration = { workflows: Partial<Record<string, WorkflowDefinition>> };

export function workflowFor(kind: string, configuration: ProtocolConfiguration): WorkflowDefinition | undefined {
  return configuration.workflows[kind];
}
