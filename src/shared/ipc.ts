/** IPC channel names, shared by the main process and the preload script. */
export const IPC = {
  getSnapshot: 'whack:get-snapshot',
  saveOAuthClient: 'whack:save-oauth-client',
  addAccount: 'whack:add-account',
  cancelAddAccount: 'whack:cancel-add-account',
  removeAccount: 'whack:remove-account',
  setActiveAccount: 'whack:set-active-account',
  listInbox: 'whack:list-inbox',
  applyLabelAction: 'whack:apply-label-action',
  labelEvent: 'whack:label-event',
  refreshRequested: 'whack:refresh-requested',
} as const;
