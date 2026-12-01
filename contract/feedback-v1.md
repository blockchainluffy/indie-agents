# The feedback payload, version 1

What an app POSTs to the judge's `/feedback`, as JSON, with
`Authorization: Bearer <FEEDBACK_SECRET>`. The judge answers 202 `{ id }`
(queued), 200 `{ id, duplicate: true }` (an id it has seen), 400 (invalid,
or an unknown app), 401 (wrong secret), 503 (the app registry is unreachable;
try again later). The app's own server fills in everything but `report`,
`images`, `video` and `context`: never take those fields from a browser.

```json
{
  "version": 1,
  "app": "indie-chat",
  "id": "fb_<16 hex>",
  "sentAt": "2026-11-17T14:05:00Z",
  "deployment": "indie.chat",
  "commit": "c791a21 | dev",
  "sender": { "email": "...", "role": "member" },
  "report": { "what": "...", "expected": "..." },
  "images": ["data:image/png;base64,..."],
  "video": "data:video/quicktime;base64,...",
  "context": { "view": "agent", "agentName": "...", "appName": null, "appTemplate": null,
               "workspace": "General", "lang": "en", "theme": "dark",
               "userAgent": "...", "viewport": "1440x900", "path": "/indie.chat.html" }
}
```

| Field | Rule |
|---|---|
| `app` | The app's id in the Indie Box registry (`[a-z0-9-]`, at most 64). The judge looks it up to find the repo. |
| `id` | `fb_` + 16 hex characters, unique per report. |
| `commit` | The commit the app runs (`[\w.-]`, at most 80), or `dev`. |
| `sender` | Shown only in the GitHub issue's footer, never to the model. |
| `report.what` | Required, 1 to 5,000 characters. `expected` optional, at most 5,000. |
| `images` | At most 3 data URLs, png/jpeg/webp, each at most 2 MB decoded. |
| `video` | Optional. One screen recording as a data URL: `video/mp4`, `video/quicktime` (MOV) or `video/webm`, at most 25 MB decoded. Its first bytes must match its type. The judge reads the first 3 minutes. |
| `context` | Optional strings, each cut to 300 characters; other keys are dropped. |
