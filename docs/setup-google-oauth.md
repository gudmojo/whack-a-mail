# Setting up Google OAuth

Whack-a-Mail reaches Gmail through an **OAuth client that you own**. You create it once in
Google Cloud Console, free of charge, and paste two values into the app. The same client works
for all your Gmail accounts.

Why you have to do this yourself: apps that request Gmail access under a shared client must
pass Google's verification, including a paid security assessment. For a personal tool, your own
client is simpler. (Background: [ADR 0006](adr/0006-gmail-access-and-token-storage.md).)

Google reorganises this console from time to time, so menu names may differ slightly from the
ones below. Google's own instructions are at
<https://developers.google.com/workspace/guides/create-credentials>.

## 1. Create a project

1. Open <https://console.cloud.google.com/> and sign in with any Google account. It does not
   have to be one of the Gmail accounts you will use in the app.
2. Create a new project, for example "Whack-a-Mail".

## 2. Enable the Gmail API

1. Go to **APIs & Services → Library**.
2. Search for **Gmail API** and click **Enable**.

## 3. Configure the consent screen

1. Go to **APIs & Services → OAuth consent screen** (also shown as **Google Auth Platform**).
2. Choose **External** as the user type, unless every account you will use belongs to your own
   Google Workspace organisation, in which case **Internal** is simpler.
3. Fill in an app name (for example "Whack-a-Mail") and your email address where asked.
4. Under **Data access** (scopes), add this scope:

   ```
   https://www.googleapis.com/auth/gmail.modify
   ```

   It lets the app read mail and change and create labels. It does not allow permanent
   deletion.

5. Under **Audience** (test users), add every Gmail address you want to use in Whack-a-Mail.
   While the app is in "Testing" status, only these addresses can sign in.

## 4. Create the OAuth client

1. Go to **APIs & Services → Credentials** (or **Google Auth Platform → Clients**).
2. Click **Create credentials → OAuth client ID**.
3. Application type: **Desktop app**. Name it anything.
4. Copy the **Client ID** and the **Client secret**.

## 5. Enter them in Whack-a-Mail

Start the app. On the first screen, paste the client ID and the client secret and click
**Save OAuth client**, then **Connect Gmail account**. Your browser opens Google's sign-in
page; choose the account and allow access.

Because your client is unverified, Google shows a "Google hasn't verified this app" page.
That is expected for a personal client: click **Advanced** and continue.

The app stores the client secret encrypted with your macOS Keychain. Do not commit it or the
downloaded `client_secret_*.json` file to a repository (the project's `.gitignore` already
excludes that file name).

### Alternative: environment variables

Instead of typing the values into the app, you can set them in the environment. They take
precedence over the saved ones.

```bash
export WHACK_GOOGLE_CLIENT_ID="1234567890-abc.apps.googleusercontent.com"
```

```bash
export WHACK_GOOGLE_CLIENT_SECRET="your-client-secret"
```

## Things to know

- **Signing in again after a week.** For an _External_ app left in **Testing** status, Google
  expires the sign-in after about seven days. Whack-a-Mail then shows "Sign in again". To stop
  that, open the consent screen's **Audience** page and choose **Publish app** to move it to
  "In production". For a personal app you can stay unverified; Google keeps showing the
  warning page at sign-in. Google's policies on this change, so check the console's own notes.
- **"Access blocked" or "Error 403: access_denied".** The account you chose is not on the test
  user list (step 3.5), or the Gmail API is not enabled (step 2).
- **"redirect_uri_mismatch".** The client was not created as type **Desktop app**. Create a
  new one of that type.
- **Revoking access.** Removing an account in Whack-a-Mail deletes its tokens from your Mac.
  To revoke the grant at Google as well, open <https://myaccount.google.com/permissions> for
  that account and remove the app.
