# Campaign Manager

A responsive Kinangop campaign dashboard for desktop and mobile browsers. The web client is a single `index.html` file and uses Supabase for shared accounts and campaign data.

## Run it

Open `index.html` in a modern browser or serve it from an HTTPS static host. The app requires an internet connection to reach Supabase and the Supabase JavaScript CDN. The frontend uses the project's publishable key; privileged database access is restricted to authenticated RPCs and the `auth-codes` Edge Function.

## Kinangop scope

The workspace is restricted to Kinangop Constituency and its eight wards: Engineer, Gathara, North Kinangop, Murungaru, Njabini/Kiburu, Nyakio, Githabai, and Magumu. Member and polling-station forms, imports, search, reporting, event audiences, and agent submissions use this scope.

The supplied ward workbook is loaded as 115 polling centres, 226 numbered polling stations, and 115,547 registered voters. Voter totals are recorded at the centre level because the workbook does not split voters among a centre's numbered stations. Open a centre to add coordinators and assign members separately to each numbered polling station.

The browser's local storage is used only as a convenience backup. The authoritative campaign state and user profiles are stored in Supabase; no browser-local member or event records are automatically uploaded.

## Supabase setup

The configured project is `zopbzscgfajlwalpliad`. The SQL migrations are applied and `supabase/functions/auth-codes/index.ts` is deployed as the `auth-codes` Edge Function with gateway JWT verification disabled. The function checks administrator bearer tokens itself for protected actions. If the function source changes, redeploy it with that gateway setting unchanged.

Before creating the first administrator, set a private `ADMIN_BOOTSTRAP_CODE` Edge Function secret in Supabase. Use a high-entropy value of at least 32 characters and do not commit or publish it. The first account setup screen requires this code. If it has not been set, bootstrap will fail; secret values must be entered directly in the Supabase dashboard.

The administrator creates one-time onboarding codes for staff and agents. Invites can be linked to an existing member and a Kinangop ward; linked member details are shown in user access. Codes expire after 24 hours; users set their password during redemption and need administrator approval before signing in. Administrators can approve/disable users, revoke invitations, and issue one-hour password reset codes. Users are logged out after 5 minutes without activity.

Campaign state is shared across devices and uses revision checks to report concurrent edits instead of silently overwriting them. Field agents can submit member records for review; only administrators can approve or reject those submissions. The app blurs on window focus changes and warns on supported screenshot shortcuts, but a web page cannot block operating-system screenshots.

## Polling station import

Add polling centres individually or upload an `.xlsx`, `.csv`, or `.tsv` file. The first worksheet (for `.xlsx`) or row (for delimited files) must have `Constituency`, `Ward`, and `Station Name` columns. `Registered Voters` and `Polling Stations` are optional; the latter defaults to one. Rows outside Kinangop, invalid rows, and duplicate centres are skipped and included in the import summary.

The template button downloads an Excel-compatible CSV header row. Save Excel workbooks as `.xlsx`, or export as CSV/TSV if the browser cannot read a workbook.

## Members, events, and SMS

New members need a primary phone number; a secondary phone number is optional. The optional primary recruiter can be any existing Kinangop member. Leaving the recruiter blank marks the person as a main member; multiple main members are allowed in a ward. The members page shows a ward-grouped tree with expandable recruiter branches, plus a collapsible flat directory. Existing saved member records with the earlier phone field are treated as having that number as their primary, and records without a recruiter appear as main members. CSV member exports include the primary recruiter.

The dashboard includes member and voter totals, ward statistics, CSV member export, a six-month registration chart, and directory search by name, phone, ward, or station. The overview map can switch between live ward member totals and polling-centre pins. Centre pins show assigned-member totals; selecting a pin opens the centre's numbered polling-station breakdown. Centre locations are stored once per polling centre and shared by its assigned members.

Administrators can set a centre pin while adding a member or from the centre detail page. **Find this centre in Google Maps** opens a centre-specific search; paste latitude/longitude or a full Google Maps URL containing coordinates into the app to save the pin. Shortened Maps share URLs do not expose coordinates to the app. No Google Maps API key is required; unmapped centres remain listed with links so administrators can locate them. Pins are checked against the selected ward boundary. Boundary shapes are adapted from geoBoundaries Kenya ADM3 (2020), licensed under CC BY 4.0.

Administrators can schedule events for Kinangop or an optional ward, update the diary status to held or closed, and invite all matching members or selected individuals. Ward-specific events show only members in that ward by default; **Show all Kinangop wards** widens the invite list when members from other wards should also be invited. The invitation list shows member names, wards, and phone numbers. Edit the invitation, then use **Open SMS with selected numbers** to prefill the selected members' valid primary and secondary numbers in the phone's SMS composer, or **Copy selected numbers** to copy a comma-separated list for pasting into a messaging app. The administrator reviews and sends the message from the phone; the app does not send or schedule texts in the background.

## Web and Android packaging

Vercel builds the static site with `npm run build:web` and serves the generated `www` directory. Capacitor wraps that same web client for Android:

For Android builds, install Android SDK Platform 37, Build Tools, and Platform Tools. Use Java 17 or newer (Android Studio's bundled JDK works) and set `JAVA_HOME` to that JDK and `ANDROID_HOME` to the SDK directory (usually `%LOCALAPPDATA%\Android\Sdk` on Windows).

```powershell
npm ci
npm run android:add
npm run android:sync
Set-Location android
.\gradlew.bat assembleDebug
```

The debug APK is written to `android\app\build\outputs\apk\debug\app-debug.apk`. Android's native activity uses `FLAG_SECURE` to block screenshots and screen recordings; this protection does not apply to the web client. A release APK needs a private signing key and has not been configured.
