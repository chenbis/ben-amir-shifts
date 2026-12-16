# iPhone Shortcut: send a shift table to the agent

You need two values from the person who deployed the agent:

- **Webhook URL**: `https://api.cursor.com/v1/agent-sdk/5f362a14-c2b9-4012-b635-ce32ef138e80/channels/shortcut/schedule`
- **Secret**: the value stored as the `SHORTCUT_SECRET` deployment secret

## Build the Shortcut

1. Open **Shortcuts** and tap **+**.
2. Tap the Shortcut name, choose **Details**, turn on **Show in Share Sheet**,
   and set the input to **Images** only.
3. Add **Resize Image** and set the width to **1000** (leave height automatic).
4. Add **Convert Image**: format **JPEG**, quality **50%**, and turn off **Preserve Metadata**.
   Hosting rejects requests above about 256 KB, which a full-size screenshot exceeds.
5. Add **Base64 Encode** with the converted image as input. Set **Line Breaks** to **None**.
6. Add **Get Contents of URL**:
   - URL: the webhook URL
   - Method: **POST**
   - Headers: `x-shortcut-secret` = the secret
   - Request Body: **JSON**, one field `image` (Text) = the **Base64 Encoded** result
7. Add **Show Result** with the **Contents of URL**. Empty means it was accepted;
   `Unauthorized` means a wrong secret; `Request body is too large` means the image is too big.
8. Name the Shortcut "תורנויות בן אמיר".

## Use it

1. Open the schedule screenshot in Photos. Crop it to just the table first.
2. Tap **Share**, then **תורנויות בן אמיר**.
3. After about a minute, the shifts and a summary event show up in Calendar.
   If the agent could not read the table, a "סוכן התורנויות: ..." event for today says why.

The webhook always answers `202` at once. The agent works after the request ends.

## Calendar secrets

| Secret | Value |
| --- | --- |
| `ICLOUD_APPLE_ID` | The Apple ID email that owns the calendar |
| `ICLOUD_APP_PASSWORD` | An app-specific password from appleid.apple.com → Sign-In and Security → App-Specific Passwords |
| `ICLOUD_CALENDAR_NAME` | The calendar's name exactly as shown in the Calendar app |
| `SHORTCUT_SECRET` | Any long random string; the same value goes in the Shortcut header |
