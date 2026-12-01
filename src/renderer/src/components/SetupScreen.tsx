import { useState, type FormEvent } from 'react';
import type { OAuthClientConfig } from '../../../shared/types';

interface SetupScreenProps {
  oauthClientConfigured: boolean;
  onSaveClient(client: OAuthClientConfig): void;
  onConnect(): void;
}

/** First-run screen: paste a Google OAuth client, then connect the first Gmail account. */
export function SetupScreen({ oauthClientConfigured, onSaveClient, onConnect }: SetupScreenProps) {
  const [clientId, setClientId] = useState('');
  const [clientSecret, setClientSecret] = useState('');
  const [editingClient, setEditingClient] = useState(false);
  const showClientForm = !oauthClientConfigured || editingClient;

  const submit = (event: FormEvent): void => {
    event.preventDefault();
    onSaveClient({ clientId, clientSecret });
    setEditingClient(false);
  };

  return (
    <main className="setup">
      <h1 className="logo logo-large">
        Whack<span className="logo-dash">-a-</span>Mail
      </h1>
      <p className="setup-tagline">One click. Gone from the inbox.</p>

      {showClientForm ? (
        <form className="setup-card" onSubmit={submit}>
          <h2>1 · Bring your Google OAuth client</h2>
          <p>
            Whack-a-Mail talks to Gmail through an OAuth client that you own. Create a “Desktop app” client in
            Google Cloud and paste its ID and secret here. The steps are in{' '}
            <code>docs/setup-google-oauth.md</code>.
          </p>
          <label>
            Client ID
            <input
              type="text"
              value={clientId}
              onChange={(event) => setClientId(event.target.value)}
              placeholder="1234567890-abc.apps.googleusercontent.com"
              autoComplete="off"
              spellCheck={false}
              required
            />
          </label>
          <label>
            Client secret
            <input
              type="password"
              value={clientSecret}
              onChange={(event) => setClientSecret(event.target.value)}
              autoComplete="off"
              spellCheck={false}
              required
            />
          </label>
          <button type="submit" className="button button-primary">
            Save OAuth client
          </button>
        </form>
      ) : (
        <div className="setup-card">
          <h2>2 · Connect Gmail</h2>
          <p>
            Your browser opens Google’s sign-in page. Whack-a-Mail asks for permission to read your mail and
            change its labels. It cannot send or permanently delete anything.
          </p>
          <button type="button" className="button button-primary" onClick={onConnect}>
            Connect Gmail account
          </button>
          <button type="button" className="button button-ghost" onClick={() => setEditingClient(true)}>
            Change OAuth client
          </button>
        </div>
      )}
    </main>
  );
}
