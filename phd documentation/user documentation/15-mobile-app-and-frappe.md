[Contents](README.md)  ·  [Open dashboard](https://phd-engineer-322707862847.asia-south1.run.app/projects)

# A mobile app with a Frappe app behind it

Your **mobile app** is what people have on their phone. The **Frappe app** behind it keeps the data, such as orders and customers. This page brings the two together on one computer. You do not have to be a developer. Do one step after the other.

**At the end** each of the two has its own project in the dashboard and its own GitHub account. The mobile app reaches your bench from a phone, and people sign in inside it. Claude knows in the mobile app what the Frappe app offers, and hears when that changes.

```text
my-shop/                 the folder around the two
├── frappe-bench/        the bench
│   ├── apps/shop_api/   the Frappe app, on GitHub under demo-work
│   └── sites/           your site, with its data
└── mobile-app/          the mobile app, on GitHub under demo-shop
```

| Word | What it means |
| --- | --- |
| **Bench** | The folder in which Frappe keeps your apps and your sites |
| **Site** | It has the data and answers when an app asks for something. On this page it is `shop.localhost` |
| **Frappe app** | Your own app on the bench. On this page it is `shop_api` |
| **Function** | One thing that the Frappe app does when the mobile app asks for it, such as "make an order" |
| **Simulator** and **emulator** | A phone in a window on your computer. For an iPhone it is called a simulator, for an Android phone an emulator |
| **Account** | The name you sign in to GitHub with |
| **Token** | A password for a program. You make one for GitHub. The mobile app gets one of its own for each person who signs in |

Write your own names in place of `my-shop`, `frappe-bench`, `mobile-app`, `shop_api`, `shop.localhost`, `demo-work` and `demo-shop`.

The dashboard has the same steps in short, under **Guide → A mobile app with a Frappe app behind it**.

## Before you start

You need four things.

- **A bench with your own app on a site.** If you have none, do steps 1 to 3 of [A Frappe bench and all its apps](14-frappe-bench.md), then come back here.
- **The folder of your mobile app**, with its own place on GitHub. [Several services in one folder](13-several-services.md) shows how to get one, under **Give a folder its own repository**.
- **The helper `phd`** on this computer. [Connect a Mac or Linux computer](05-connect-mac.md) shows how to get it. An older `phd` does not know every command of this page: [update it](05-connect-mac.md#update-an-existing-agent) first.
- **A token for each GitHub account**, saved in the dashboard. [GitHub accounts](03-github.md) shows how.

**Never move a bench to another folder.** Its programs remember the folder in which they were made, and the site does not start in another one. If the two are in different places, leave them there. Step 1 shows both ways. The folders above a bench must not have a space in their names, or you cannot make a new app in it.

## 1. Link the two and connect them

**Are both in one folder?** Then one command does everything.

1. Open Terminal. On a Mac, press Command and Space, type Terminal and press Return.
2. Go into the folder that holds both.

   ```sh
   cd ~/my-shop
   ```

3. Type this line and press Return. It shows what it will do, and changes nothing before you say yes.

   ```sh
   phd link --all
   ```

4. Read the list. The bench stands there with your app, and the mobile app with its address on GitHub.
5. Type `y` and press Return.
6. Does Terminal ask which app you work on most? Type the number of the app behind your mobile app, and press Return. With only one app of your own, this question does not come.

![Terminal lists the bench with shop_api and the mobile app, links both and connects them](screen%20shots/mobile-link.webp)

**You should see** a check mark beside each folder, and the words **Connected as my-shop**. Go on with [step 2](#2-choose-the-github-account-of-each).

The folder around the two has a project too. Use its board for work that concerns both, and start Claude Code there when it should change both together.

**Are they in two places?** Then link each one alone, and connect them in the dashboard.

1. Go into the folder of the bench.

   ```sh
   cd ~/frappe-bench
   ```

2. Link it. When Terminal asks, type `y` and press Return.

   ```sh
   phd link --all
   ```

3. Go into the folder of the mobile app.

   ```sh
   cd ~/mobile-app
   ```

4. Make a project for it.

   ```sh
   phd link --create "Mobile app"
   ```

5. Open the project **Mobile app** in [Projects](https://phd-engineer-322707862847.asia-south1.run.app/projects), and go down to **Connected projects**.
6. Choose **Connect a project**.
7. In the list **Project**, choose the bench.
8. In the list below it, tick your app. Click beside the list to close it.
9. Choose **Connect**.

![The form that connects the mobile app with the app shop_api of the bench](screen%20shots/mobile-connect.webp)

**You should see** both in one table under **Connected projects**, and the name of your app beside the bench. In the project of the bench, **Code → Frappe** names the mobile app too. In every line of the next steps, leave out `my-shop/`.

## 2. Choose the GitHub account of each

Only an owner can do this. The dashboard uses the account to show pull requests. A **pull request** is a proposed change that waits for approval.

1. Open the project of the mobile app, and go down to **Connected projects**.
2. In the row of the bench, choose **Choose account**.
3. Open the list **Choose an account** and choose the account of the Frappe app.
4. Choose **Use it**.
5. Do the same in the row of the mobile app, with its own account.

![The bench and the mobile app in one table, each with its own GitHub account](screen%20shots/mobile-accounts.webp)

**You should see** both login names in the table. The folder around the two, here **my-shop**, can stay without an address and without an account.

Git sends the code from this computer, so tell it too. If Terminal answers with a line that has `credential.helper` in it, type that line too, in the same folder. Then Git remembers the token, and Claude can send code as well.

1. Go into the folder of the Frappe app.

   ```sh
   cd ~/my-shop/frappe-bench/apps/shop_api
   ```

2. Say which account it uses. Return keeps the name and the e-mail address that stand in brackets.

   ```sh
   phd git account demo-work
   ```

3. Go into the folder of the mobile app.

   ```sh
   cd ~/my-shop/mobile-app
   ```

4. Say which account this one uses.

   ```sh
   phd git account demo-shop
   ```

**You should see** a check mark and the name of the account, both times. Does Terminal show three steps in place of the check mark? Then this folder is not on GitHub yet. Do them first.

Linking has put new files into the folder of the mobile app, such as `.phd.json`. They tell your other computers which project the folder belongs to. [Several services in one folder](13-several-services.md#the-github-account-on-this-computer) shows how to save and send them.

## 3. See what the Frappe app offers

1. Open the project of the bench and choose **Code → Frappe**.
2. Go down to **Functions and DocTypes**.

![Three functions of shop_api, each with what it needs and one sentence about it](screen%20shots/mobile-functions.webp)

**You should see** every function that the mobile app can ask for. Below them are the **DocTypes**. A DocType is one kind of record, such as an order. Claude reads the same list when it works on the mobile app, so you do not have to explain the Frappe app to it.

| Beside a function | What it means |
| --- | --- |
| **GET** | It only reads something |
| **POST** | It changes something, such as making an order |
| **No sign-in needed** | Everybody can ask for it, also without an account on your site. That is right for opening hours, and wrong for orders |

**Is the list empty?** Then your app has no function for other programs yet. Start Claude Code in the folder of the Frappe app and write: "Our mobile app must make an order and show the orders of the person who is signed in. Write a function for each, and say in one sentence what it does." When Claude has finished, come back to this list. The functions are in it now.

## 4. Let a phone reach the bench

A phone does not know the name `shop.localhost`. It asks for the number of your computer, and then the bench must know which site is meant. A bench can have many sites, and usually the name in the address decides. A number is no name, so you choose the site once.

1. Go into the folder of the bench.

   ```sh
   cd ~/my-shop/frappe-bench
   ```

2. Choose the site that answers when nobody names one.

   ```sh
   bench use shop.localhost
   ```

3. Start the site, and leave this window open. Does it run already? Press Control and C in its window first, because it learns of the choice only when it starts.

   ```sh
   bench start
   ```

4. Open a second window of Terminal and ask for the number of your computer. This line is for a Mac. If it shows nothing, type `en1` in place of `en0`. On Ubuntu, type `hostname -I` and take the first number.

   ```sh
   ipconfig getifaddr en0
   ```

5. Connect the phone to the same Wi-Fi as the computer.
6. On the phone, open the browser and type this address, with your number in place of `192.168.1.20`.

   ```text
   http://192.168.1.20:8000/api/method/ping
   ```

**You should see** `{"message":"pong"}` on the phone. That is the answer of your site.

The address depends on where the mobile app runs.

| The mobile app runs in | It finds the bench at |
| --- | --- |
| The simulator of an iPhone | `http://localhost:8000` |
| The emulator of an Android phone | `http://10.0.2.2:8000` |
| A real phone | `http://192.168.1.20:8000`, with your number |

Claude writes these addresses into the app.

1. Go into the folder of the mobile app.

   ```sh
   cd ~/my-shop/mobile-app
   ```

2. Start Claude Code.

   ```sh
   claude
   ```

3. Write, with your number: "The bench answers at http://localhost:8000 in the iPhone simulator, at http://10.0.2.2:8000 in the Android emulator and at http://192.168.1.20:8000 on a real phone. Allow http only in the test version of the app, and only for these addresses. Let this version ask the phone for access to the local network."

**You should see** that the app shows something from your site, for example the opening hours. An iPhone asks once whether the app may reach devices in your network, and so does a phone with Android 17 or newer: choose **Allow**. The number of your computer can change when it joins the Wi-Fi again. Then ask for it once more and tell Claude the new one.

**Why the last two sentences for Claude?** With `http`, others in the same Wi-Fi can read along. So phones refuse such an address unless the app allows it. And an app must ask you before it may reach devices in your network. You do not have to know how: Claude does it. These are the sources.

| Phone | What it does | Where that is written |
| --- | --- | --- |
| Android | Since Android 9 it refuses `http`, unless the app allows it for one address | [Network security configuration](https://developer.android.com/privacy-and-security/security-config) |
| Android | Since Android 17 it blocks devices in your network until the app asks you. Choose **Allow** | [Local network permission](https://developer.android.com/privacy-and-security/local-network-permission) |
| Android emulator | It calls itself `localhost`. Your computer is `10.0.2.2` | [Emulator networking](https://developer.android.com/studio/run/emulator-networking-address) |
| iPhone | It refuses `http`, unless the app allows it. Names in your own network have a setting of their own | [NSAllowsLocalNetworking](https://developer.apple.com/documentation/bundleresources/information-property-list/nsapptransportsecurity/nsallowslocalnetworking) |
| iPhone | It asks once whether the app may reach devices in your network. Choose **Allow** | [Local network](https://support.apple.com/en-us/102229) |

**Does your app also run in a browser?** Then the site must allow the address it has there. Type this line in the folder of the bench, with that address.

```sh
bench --site shop.localhost set-config -p allow_cors '["http://localhost:8081"]'
```

The site takes it within a minute, without a new start. **`allow_cors` is never `"*"` on a site with real data.** With it, any website that a person opens could ask your site for the data of this person.

## 5. Let people sign in inside the app

**A key or a secret in an app can be read by everybody who has the app.** So the app gets none. It opens the sign-in page of your site, and the person signs in there. Then the site gives the app a token for this one person.

This way has a name: OAuth with PKCE. OAuth means that the password is typed on the site and never in the app. PKCE is the proof that the app which began the sign-in is the one that gets the token. Frappe has both built in.

First ask Claude in the folder of the mobile app: "After the sign-in, the browser must open our app again. Choose an address for that, such as com.example.shop://signed-in. Set it up in the app and tell me the address."

Then tell your site about the app.

1. Open `http://localhost:8000/app/oauth-client` in your browser, and sign in as **Administrator**.
2. Choose **Add OAuth Client**.
3. Under **Allowed Roles**, choose the role that the people who use the app have on your site, such as `Customer Shop`. Is there none? Then choose **All**, which means everybody who has an account on your site.
4. Under **Default Redirect URI**, type the address that Claude told you.
5. Under **App Name (Client Name)**, type the name of your app. People see it when they sign in.
6. Under **Redirect URIs**, type the same address again, and no second one.
7. Open **Advanced Settings**.
8. Under **Token Endpoint Auth Method**, choose **None**. It means that the app has no secret.
9. Choose **Save**.

![The form of an OAuth Client on the site, filled in for the mobile app](screen%20shots/mobile-oauth.webp)

**You should see** a **Client ID** at the top. It is only a name, so it may stand in the app. Leave the **Client Secret** where it is: the app does not need it.

Now let Claude build the sign-in. Copy this into Claude Code in the folder of the mobile app, with your Client ID and your address: "Read what the Frappe app offers with `phd_app_api` before you write a call. Let the person sign in with OAuth and PKCE. Put no key and no secret into the app. The Client ID is c7gfr35968, and the address to come back to is com.example.shop://signed-in."

**You should see** the sign-in page of your site when you sign in inside the app. After it comes the page **Confirm Access**. Choose **Allow**, and the app opens again.

**Does the page say "Invalid client_id parameter value"?** Then the person does not have the role under **Allowed Roles**. If you leave that field empty, only people who may open the desk of Frappe can sign in.

A token ends after an hour. The app gets a new one by itself, without a new sign-in. When a person signs out, the app should tell the site, and the token is worth nothing from then on. Tell Claude: "Get a new token with the refresh token when the old one has ended. Revoke the token when the person signs out."

## 6. One wish, a card on each side

"The customer chooses the day of the delivery" needs a change in both apps. Write one card for each, because each side has its own board and goes live on its own day.

1. Open the project of the bench, and open its **Board**.
2. Under **To do**, choose **Add card**.
3. Write what the Frappe app should do, such as "Orders have a delivery day".
4. In the menu that says **The bench itself**, choose your app.
5. Choose **Add card**.

![The new card for the app shop_api on the board of the bench](screen%20shots/mobile-card-frappe.webp)

Now the other side.

1. Open the project of the mobile app, and open its **Board**.
2. Under **To do**, choose **Add card**.
3. Write what the mobile app should do, such as "Choose the delivery day".
4. Choose **Add card**.

![The new card on the board of the mobile app](screen%20shots/mobile-card-app.webp)

Begin with the Frappe app.

1. Go into its folder.

   ```sh
   cd ~/my-shop/frappe-bench/apps/shop_api
   ```

2. Start Claude Code.

   ```sh
   claude
   ```

3. Write: "Look at the open cards of this app and begin with the first one."
4. When Claude has finished, open the project of the mobile app and choose **Activity**.

![The project of the mobile app says what is new in shop_api](screen%20shots/mobile-news.webp)

**You should see** what is new in the Frappe app. Claude reads the same words when you start it in the folder of the mobile app. Do that now, and write the same sentence for the second card.

## 7. Which side goes live first

**The Frappe app goes first.** People get a new version of the mobile app days or weeks later, and some never get it. So old and new versions ask the same Frappe app for a long time, and it must answer both.

1. In the Frappe app, add. Do not rename or remove. A new function disturbs no old version. A new **argument**, which is a detail that a function asks for, disturbs none if it can be left out.
2. Put the Frappe app on your live site. Try it with the mobile app that people have now.
3. Then send out the new mobile app.
4. Remove the old function last, when nobody has an old version any more.

| What changes in the Frappe app | Does an old version of the mobile app go on working? |
| --- | --- |
| A new function | Yes |
| A new argument that can be left out | Yes |
| A new argument that must be there | No |
| A function, an argument or a field gets another name | No |
| A function or a field is removed | No |

Claude follows this rule in the Frappe app, and tells you before something must go.

**Does Activity say that a function "needs a new argument" or "is gone"?** Then older versions of the mobile app stop working. Tell Claude in the folder of the Frappe app: "Older versions of the mobile app must go on working. Bring back what is gone, and let new arguments be left out."

**The version that people get uses your live site.** Its address begins with `https`. Do [step 5](#5-let-people-sign-in-inside-the-app) once more on that site, because it needs an OAuth Client of its own.

## If something goes wrong

| What you see | What to do |
| --- | --- |
| `192.168.1.20 does not exist` on the phone, on a page with **Not Found** | The bench does not know which site is meant. Type `bench use shop.localhost`. Then press Control and C in the window of the site, and type `bench start` again |
| The phone waits, or cannot open the page | Is the phone in the same Wi-Fi? Does `bench start` still run? Has the number of the computer changed? If all three are right, the firewall of the computer stops the phone |
| The address opens in the browser of the phone, but your app gets no answer | The app may not reach your network yet. On an iPhone, open **Settings**, then **Privacy & Security**, then **Local Network**, and turn your app on. With Android 17 or newer, open **Settings**, then **Apps**, then your app, then **Permissions**, then **Nearby devices**, and choose **Allow**. Is it not there? Tell Claude: "Let the app ask the phone for access to the local network" |
| It works in the iPhone simulator, but not in the Android emulator | There the address is `http://10.0.2.2:8000`, not `localhost` |
| `Invalid client_id parameter value` | The person does not have the role under **Allowed Roles** of the OAuth Client, or the Client ID in the app is another one |
| `Mismatching redirect URI` | The address in the app and the one under **Redirect URIs** must be the same, letter for letter. The field is empty, or it has two addresses. Write one |
| `You are not permitted to access this resource` | The app asked without a token. Tell Claude: "Send the token of the person with every call" |
| `Insufficient Permission`, although the person has signed in | Their role may not make or see this kind of record yet. Tell Claude in the folder of the Frappe app, with your role: "People with the role Customer Shop make orders in the mobile app, and each of them sees only their own. Give the role the rights for that" |
| It works for an hour, and then every call is refused with `401` | The token has ended. Tell Claude: "Get a new token with the refresh token when the old one has ended" |
| An error with the word `CORS`, only in the browser | The site does not allow the address of that page yet. See the end of [step 4](#4-let-a-phone-reach-the-bench) |
| **Functions and DocTypes** says that no computer has sent this list yet | Type `phd index` in the folder of the bench |
| Claude in the mobile app does not know the Frappe app | The two are not connected. Look under **Connected projects**: the name of your app must stand beside the bench. If not, do [step 1](#1-link-the-two-and-connect-them) |
| `No module named 'frappe'` after you moved the bench | A bench works only in the folder in which it was made. Move it back there |
| `No virtual environment or system Python installation found` when you make an app | A folder above the bench has a space in its name. Make a bench in a folder without one, and get your apps from GitHub there |
| `unknown option --all` | `phd` on this computer is an older one. [Update it](05-connect-mac.md#update-an-existing-agent) |

---

[← Previous](14-frappe-bench.md)  ·  [Contents](README.md)
