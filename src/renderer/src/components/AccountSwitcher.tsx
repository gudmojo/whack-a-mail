import { useEffect, useRef, useState, type CSSProperties } from 'react';
import type { Account } from '../../../shared/types';
import { accountColor, accountInitial } from '../lib/format';
import { ChevronIcon, CloseIcon, PlusIcon } from './icons';

interface AccountSwitcherProps {
  accounts: Account[];
  activeAccountId: string | null;
  pendingCounts: Record<string, number>;
  onSwitch(accountId: string): void;
  onAdd(): void;
  onRemove(accountId: string): void;
}

function Avatar({ account }: { account: Account }) {
  return (
    <span
      className="avatar"
      style={{ '--account-color': accountColor(account.id) } as CSSProperties}
      aria-hidden="true"
    >
      {accountInitial(account.email)}
    </span>
  );
}

/** Title-bar menu for switching between, adding and removing Gmail accounts. */
export function AccountSwitcher({
  accounts,
  activeAccountId,
  pendingCounts,
  onSwitch,
  onAdd,
  onRemove,
}: AccountSwitcherProps) {
  const [open, setOpen] = useState(false);
  /** The account whose "remove" was clicked once and now waits for confirmation. */
  const [confirming, setConfirming] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const active = accounts.find((account) => account.id === activeAccountId);

  useEffect(() => {
    if (!open) return;
    const close = (): void => {
      setOpen(false);
      setConfirming(null);
    };
    const onPointerDown = (event: PointerEvent): void => {
      if (!rootRef.current?.contains(event.target as Node)) close();
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') close();
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const closeMenu = (): void => {
    setOpen(false);
    setConfirming(null);
  };

  return (
    <div className="account-switcher" ref={rootRef}>
      <button
        type="button"
        className="account-button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={active ? `Account: ${active.email}` : 'Accounts'}
        onClick={() => (open ? closeMenu() : setOpen(true))}
      >
        {active && <Avatar account={active} />}
        <span className="account-email">{active?.email ?? 'No account'}</span>
        <ChevronIcon />
      </button>

      {open && (
        <div className="account-menu" role="menu" aria-label="Gmail accounts">
          {accounts.map((account, index) => {
            const pending = pendingCounts[account.id] ?? 0;
            const isActive = account.id === activeAccountId;
            return (
              <div className={`account-item${isActive ? ' is-active' : ''}`} key={account.id}>
                <button
                  type="button"
                  role="menuitemradio"
                  aria-checked={isActive}
                  className="account-item-main"
                  onClick={() => {
                    closeMenu();
                    if (!isActive) onSwitch(account.id);
                  }}
                >
                  <Avatar account={account} />
                  <span className="account-email">{account.email}</span>
                  {pending > 0 && (
                    <span className="badge" title={`${pending} label changes in flight`}>
                      {pending}
                    </span>
                  )}
                  {index < 9 && <kbd className="shortcut">⌘{index + 1}</kbd>}
                </button>
                {confirming === account.id ? (
                  <button
                    type="button"
                    role="menuitem"
                    className="account-remove is-confirming"
                    onClick={() => {
                      closeMenu();
                      onRemove(account.id);
                    }}
                  >
                    {pending > 0 ? `Remove and drop ${pending} pending?` : 'Remove?'}
                  </button>
                ) : (
                  <button
                    type="button"
                    role="menuitem"
                    className="account-remove"
                    aria-label={`Remove ${account.email}`}
                    title="Remove this account from Whack-a-Mail"
                    onClick={() => setConfirming(account.id)}
                  >
                    <CloseIcon />
                  </button>
                )}
              </div>
            );
          })}
          <button
            type="button"
            role="menuitem"
            className="account-add"
            onClick={() => {
              closeMenu();
              onAdd();
            }}
          >
            <PlusIcon />
            Add Gmail account
          </button>
        </div>
      )}
    </div>
  );
}
