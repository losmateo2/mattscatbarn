# Matt's Cat Barn (`mattscatbarn.com`)

A collection of small, browser-based tools hosted via GitHub Pages.

## Apps
- **Quick Niim** (`/quickNiim/`) — Direct browser label printing for Niimbot B21 Pro (and other Niimbot printers) over Web Bluetooth or USB Serial.

## Local Development

Run Quick Niim locally:
```bash
cd quickNiim
npm install
npm run dev
```

Preview the full assembled site (welcome page + built apps):
```bash
cd quickNiim && npm run build && cd ..
mkdir -p _site/quickNiim && cp index.html CNAME _site/ && cp -r quickNiim/dist/* _site/quickNiim/
npx serve _site
```

## Deploying to GitHub Pages (`mattscatbarn.com`)

1. Push this repo to GitHub on the `main` branch.
2. In GitHub repo **Settings → Pages**:
   - Set **Source** to **GitHub Actions**.
   - Set **Custom domain** to `mattscatbarn.com` and enable **Enforce HTTPS** once DNS propagates.
3. In **Squarespace Domains** DNS settings for `mattscatbarn.com`:
   - Add four `A` records for `@` pointing to GitHub Pages:
     - `185.199.108.153`
     - `185.199.109.153`
     - `185.199.110.153`
     - `185.199.111.153`
   - Add a `CNAME` record for `www` pointing to `losmateo2.github.io`.

## License

MIT — see [LICENSE](./LICENSE). Quick Niim uses [`@mmote/niimbluelib`](https://github.com/MultiMote/niimbluelib) (MIT).

