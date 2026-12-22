export interface NoteNavigationRequest {
  key: number;
  id?: number;
  create?: boolean;
}

export function notifyWorkspaceChanged() {
  window.dispatchEvent(new Event("memopaws-workspace-refresh"));
}
