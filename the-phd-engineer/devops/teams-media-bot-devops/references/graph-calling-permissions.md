# Graph registration, permissions, and the compliance-recording policy chain

A calling/meeting bot is a normal Teams bot plus three extra layers most messaging-bot
guides never cover: manifest flags that turn on calling, application-only Graph
permissions that need tenant-admin consent, and — for compliance recording
specifically — a second, Teams-PowerShell-side authorization chain that Graph
permissions alone do not satisfy. Get all three right before you debug "why won't my
bot receive the call."

## Contents
- [App manifest: supportsCalling / supportsVideo](#manifest)
- [Register the bot and its webhook](#register)
- [Application permissions for calls](#app-perms-calls)
- [Application permissions for online meetings](#app-perms-meetings)
- [RSC permissions (chat-scoped calls)](#rsc)
- [The Calls.AccessMedia.All rule](#access-media-rule)
- [Admin consent](#consent)
- [Compliance recording: the parallel PowerShell chain](#compliance-chain)
- [The external-bot lobby policy](#lobby-policy)
- [Firewall shape](#firewall)
- [Official docs](#docs)

<a id="manifest"></a>
## App manifest: supportsCalling / supportsVideo

A calls/meetings bot is declared with two extra booleans under `bots[0]` in the app
manifest, on top of everything a normal Teams bot needs:

```json
{
  "$schema": "https://developer.microsoft.com/json-schemas/teams/v1.11/MicrosoftTeams.schema.json",
  "bots": [
    {
      "botId": "<your Microsoft App ID>",
      "scopes": ["personal", "team", "groupChat"],
      "supportsCalling": true,
      "supportsVideo": true
    }
  ]
}
```

`supportsCalling: true` lets the bot participate in calls/meetings at all;
`supportsVideo: true` additionally tells Teams the bot can send/receive video. Use
the `v1.11`+ manifest schema so your IDE validates these fields.

<a id="register"></a>
## Register the bot and its webhook

1. Create the bot registration (`https://dev.botframework.com/bots/new`), which
   creates the underlying Azure AD application if you don't already have one.
2. Add the **Teams** channel, then open the **Calling** tab, select **Enable
   calling**, and set **Webhook (for calling)** to your bot's HTTPS notification
   endpoint, e.g. `https://contoso.com/teamsapp/api/calling`. This is where Graph
   POSTs call-signaling events (incoming call, state changes) — signaling is always
   plain HTTPS, distinct from the TCP 8445 media tunnel covered in
   `azure-hosting-aks-vmss.md`.
3. **Bot Framework Emulator does not support application-hosted media bots** — you
   cannot locally emulate the media path; use the ngrok recipe in
   `dotnet-media-stack.md` for local dev instead.

<a id="app-perms-calls"></a>
## Application permissions for calls

These run without a signed-in user and every one of them requires **tenant admin
consent**. Exact names and descriptions, verbatim from the current Teams platform
docs (note: Microsoft's own display strings still literally say "preview" on all of
these as of this verification — the underlying calling-bot surface has carried that
label for years without a stated GA date; don't take it as a signal the feature is
unstable, but do re-check current wording before quoting it to a customer):

| Permission | Display string | What it allows |
|---|---|---|
| `Calls.Initiate.All` | Initiate outgoing 1:1 calls from the app (preview) | Place outbound 1:1 calls, transfer calls, without a signed-in user. |
| `Calls.InitiateGroupCall.All` | Initiate outgoing 1:1 and group calls from the app (preview) | Place outbound calls to one or many users, add participants to meetings. |
| `Calls.JoinGroupCall.All` | Join group calls and meetings as an app (preview) | Join group calls/scheduled meetings in your org; the app joins **with the privileges of a directory user**. |
| `Calls.JoinGroupCallAsGuest.All` | Join group calls and meetings as a guest (preview) | Join anonymously, **as a guest**, without directory-user privileges. |
| `Calls.AccessMedia.All` | Access media streams in a call as an app (preview) | **Get direct access to media streams in a call.** This is the one that actually turns on application-hosted media. |

Watch the exact spelling: it's singular **`JoinGroupCall`** (not `JoinGroupCalls`) for
the application permission — the plural `JoinGroupCalls` only appears in the
chat-scoped RSC permission below. Casing of `AsGuest` also varies across Microsoft's
own docs pages (`JoinGroupCallasGuest` vs `JoinGroupCallAsGuest`) — use the Azure
Portal's permission picker as the source of truth at registration time rather than
copy-pasting from any one doc page.

<a id="app-perms-meetings"></a>
## Application permissions for online meetings

| Permission | Display string | What it allows |
|---|---|---|
| `OnlineMeetings.Read.All` | Read online meeting details from the app (preview) | Read online meeting details in your org, without a signed-in user. |
| `OnlineMeetings.ReadWrite.All` | Read and create online meetings from the app (preview) on behalf of a user | Create online meetings in your org on behalf of a user, without a signed-in user. |

Both additionally require a tenant admin to configure an
[**application access policy**](https://learn.microsoft.com/en-us/graph/cloud-communication-online-meeting-application-access-policy)
(`New-CsApplicationAccessPolicy` / `Grant-CsApplicationAccessPolicy` in Teams
PowerShell) authorizing the app to act on behalf of a specific user before these
permissions actually work — the Graph admin-consent grant alone is not sufficient for
the online-meetings surface.

<a id="rsc"></a>
## RSC permissions (chat-scoped calls)

Resource-Specific Consent is a separate authorization model, scoped to a single chat
or meeting instance rather than the whole tenant, and does **not** require tenant
admin consent — the user who owns the chat can grant it:

| Permission | Action |
|---|---|
| `Calls.AccessMedia.Chat` | Access media streams in calls associated with *this* chat/meeting. |
| `Calls.JoinGroupCalls.Chat` | Join calls associated with *this* chat/meeting. |

RSC is the lighter-weight option for bots that only ever operate inside chats/meetings
they were explicitly added to (e.g., a Teams app a user installs into one specific
meeting) rather than tenant-wide calling infrastructure. Most production
compliance-recording / CVI / contact-center bots use the tenant-wide application
permissions above, not RSC.

<a id="access-media-rule"></a>
## The Calls.AccessMedia.All rule

This is the single most load-bearing sentence in the whole permission model, quoted
directly from the Graph `POST /communications/calls` API reference:

> **"For a call with app-hosted media, you need the Calls.AccessMedia.All permission
> in addition to one of the permissions"** [`Calls.Initiate.All`,
> `Calls.InitiateGroupCall.All`, `Calls.JoinGroupCall.All`,
> `Calls.JoinGroupCallAsGuest.All`, or the RSC `Calls.JoinGroupCalls.Chat`].

In practice: register `Calls.AccessMedia.All` **plus** whichever join/initiate
permission matches how your bot enters calls (most compliance-recording and
contact-center bots want `Calls.JoinGroupCall.All`; a bot that dials out wants
`Calls.InitiateGroupCall.All`). `Calls.AccessMedia.All` on its own does not let the
bot join or place a call — it only unlocks raw media *once* the call exists.

One Cloud Video Interop-specific carve-out: solutions [certified for Microsoft
Teams CVI](https://learn.microsoft.com/en-us/MicrosoftTeams/cloud-video-interop) can
call the create-call API to join meetings via meeting join links without the
`Calls.Initiate*` permissions — similar to how an external user joins through a
browser. This is a certification-gated exception, not something you can self-declare.

<a id="consent"></a>
## Admin consent

- **Azure AD v1 endpoint**: tenant admin consents from the Azure Portal (App
  registrations → your app → API permissions → Grant admin consent), when/after your
  app is installed in their org.
- **Azure AD v2 endpoint (recommended for a sign-up flow)**: build an admin-consent
  URL and send tenant admins through it —
  `https://login.microsoftonline.com/common/adminconsent?client_id=<app_id>&state=<any_number>&redirect_uri=<any_callback_url>`.
  The `redirect_uri` must be a reply URL registered on the app (Advanced Options →
  Edit Application Manifest → `replyUrls`).
- **Re-consent on every permission change.** Microsoft's docs are explicit: *"Anytime
  you make a change to your application's permissions, you must also repeat the Admin
  consent process. Changes made in the app registration portal are not reflected
  until the consent has been reapplied by the tenant's administrator."* Adding a
  single new scope silently breaks the app for every tenant until each one re-consents
  — plan customer comms for permission changes, don't just ship them.

<a id="compliance-chain"></a>
## Compliance recording: the parallel PowerShell chain

If you're building for the compliance-recording use case (see
`architecture-and-constraints.md` for why this is a partner-certified, not fully
self-serve, surface), Graph consent is not enough — a Teams admin must also run this
chain, in Teams PowerShell, against the target tenant:

**1. Create an application instance bound to your bot's Azure AD Application ID:**

```powershell
New-CsOnlineApplicationInstance `
    -UserPrincipalName cr.instance@contoso.onmicrosoft.com `
    -DisplayName ComplianceRecordingBotInstance `
    -ApplicationId <your bot's Azure AD Application (client) ID>

Sync-CsOnlineApplicationInstance -ObjectId <ObjectId from previous step>
```

`ApplicationId` here is *your* bot's app ID — contact your compliance-recording
provider's tenant admin for theirs if you're the customer integrating a third-party
solution, or use your own if you're the ISV.

**2. Create a compliance recording policy and attach the application instance:**

```powershell
New-CsTeamsComplianceRecordingPolicy `
    -Identity TestComplianceRecordingPolicy `
    -Enabled $true `
    -Description "Test policy created by tenant admin"

Set-CsTeamsComplianceRecordingPolicy -Identity TestComplianceRecordingPolicy `
    -ComplianceRecordingApplications @(
        New-CsTeamsComplianceRecordingApplication `
            -Id <ObjectId of the application instance> `
            -Parent TestComplianceRecordingPolicy
    )
```

**3. Assign the policy to the users who should be recorded:**

```powershell
Grant-CsTeamsComplianceRecordingPolicy `
    -Identity testuser@contoso.onmicrosoft.com `
    -PolicyName TestComplianceRecordingPolicy

# Verify:
Get-CsOnlineUser testuser@contoso.onmicrosoft.com |
    Select-Object SipAddress, TenantId, TeamsComplianceRecordingPolicy | Format-List
```

Once assigned, the recorder is **automatically invited** to a user's calls/meetings
per the policy — your bot does not initiate the join itself in this model; Teams
brings it in. Recorded users see a visual/audio recording notice (mandatory, not
configurable off in most cases) per the platform's notification requirements.

Licensing gate: the recorded user needs one of Microsoft 365/Office 365 A3/A5/E3/E5,
Business Premium/Standard, or a Teams Room/Shared Device license — compliance
recording is not available on every SKU.

<a id="lobby-policy"></a>
## The external-bot lobby policy

Covered in depth in `architecture-and-constraints.md`; the operative command lives
here for convenience. A tenant admin controls whether your bot gets held in the
meeting lobby pending manual approval:

```powershell
# Default in most tenants — bot is detected, held in lobby until admitted:
Set-CsTeamsEventsPolicy -Identity <policy name> -ExternalBotAccessMode RequireApprovalWhenDetected

# Bypasses detection entirely — bot joins like any participant:
Set-CsTeamsEventsPolicy -Identity <policy name> -ExternalBotAccessMode AllowBots
```

Microsoft's own doc text names `Set-CsTeamsMeetingPolicy` in prose but uses
`Set-CsTeamsEventsPolicy` in its code sample for the same `ExternalBotAccessMode`
attribute — confirm which cmdlet actually carries this parameter in your tenant's
current `MicrosoftTeams` PowerShell module version before scripting a rollout; this
looks like an unresolved documentation inconsistency rather than two valid paths.

<a id="firewall"></a>
## Firewall shape

Independent of the media-port NSG rules in `azure-hosting-aks-vmss.md`, the
compliance-recording doc prescribes network direction explicitly:

- **Outbound** from the bot VM must reach the [Azure public IP
  ranges](https://www.microsoft.com/download/details.aspx?id=56519) (a downloadable,
  weekly-updated JSON of Azure's public IP space).
- **Inbound** to the bot VM must accept traffic from the [Teams/Microsoft 365 IP
  ranges](https://learn.microsoft.com/microsoft-365/enterprise/urls-and-ip-address-ranges).

Combine this with the TCP 8445 + call-control port rules in
`azure-hosting-aks-vmss.md` for the complete NSG rule set.

<a id="docs"></a>
## Official docs

- Register Calls & Meetings Bot — https://learn.microsoft.com/en-us/microsoftteams/platform/bots/calls-and-meetings/registering-calling-bot
- Create call (permissions table, AccessMedia rule) — https://learn.microsoft.com/en-us/graph/api/application-post-calls?view=graph-rest-1.0
- Application access policy for online meetings — https://learn.microsoft.com/en-us/graph/cloud-communication-online-meeting-application-access-policy
- Microsoft Teams compliance recording (third-party) — https://learn.microsoft.com/en-us/microsoftteams/teams-recording-compliance
- Manage external bots and their access to meetings — https://learn.microsoft.com/en-us/microsoftteams/manage-external-bots
- Microsoft Graph permissions reference — https://learn.microsoft.com/en-us/graph/permissions-reference
- Cloud Video Interop certified solutions — https://learn.microsoft.com/en-us/MicrosoftTeams/cloud-video-interop
