# Publishing Cookerer to Unraid Community Applications (CA)

Cookerer ships with a ready-to-use Unraid DockerMan v2 template at [`unraid/cookerer.xml`](../unraid/cookerer.xml) and a maintainer profile at [`ca_profile.xml`](../ca_profile.xml).

## 1. Pre-Publish GitHub Checklist

1. **Make the repository Public:**
   - GitHub → `AlexaBrett/cookerer` → **Settings** → **Danger Zone** → **Change repository visibility** → **Public**.
   - Once public, GitHub Actions runs freely on pushes/PRs and raw URLs (`TemplateURL` and `Icon`) resolve without authentication.
2. **Verify the GHCR package is Public:**
   - GitHub → **Packages** → `cookerer` → **Package settings** → confirm visibility is **Public** (`ghcr.io/alexabrett/cookerer:latest`).
3. **Publish a release (if needed):**
   - Publish a SemVer GitHub Release tag (e.g. `v0.2.0`) — or run **Actions → Build and Publish Docker Image → Run workflow** with `channel: latest` on `main` — so `ghcr.io/alexabrett/cookerer:latest` reflects the latest release.

## 2. Test the Template Locally on Your Unraid Server

Before submitting to Community Applications, test the exact XML file directly on Unraid:

```bash
curl -fsSL https://raw.githubusercontent.com/AlexaBrett/cookerer/main/unraid/cookerer.xml \
  -o /boot/config/plugins/dockerMan/templates-user/my-cookerer.xml
```

1. In Unraid WebGUI → **Docker** → **Add Container** → select **`cookerer`** from the *Template* dropdown.
2. Confirm the icon loads, the `/data` path and port `8000` appear cleanly (`PUID`/`PGID` under *Show more settings*), and clicking the container icon → **WebUI** opens Cookerer where you can configure your AI provider live in **Settings**.
3. *(Optional — Unraid 7+ Tailscale HTTPS & Mobile PWA)* Toggle **Use Tailscale → On**, set **Tailscale Hostname** to `cookerer`, enable **Tailscale Serve**, click **Apply**, and approve the auth URL in the container logs. This gives Cookerer a trusted `https://cookerer.<your-tailnet>.ts.net` URL for Android/iOS PWA install, Share Sheet Reel imports, and Cook Mode Screen Wake Lock.

## 3. Submit to Unraid Community Applications

1. *(Recommended by Unraid CA)* Create a support topic in the **Unraid Forums** (*Docker Containers* section) and optionally update `<Support>` in `unraid/cookerer.xml` to point to that forum thread URL (GitHub Issues also works as a support URL if preferred).
2. Validate both XML files locally before submitting:
   ```bash
   xmllint --noout unraid/cookerer.xml ca_profile.xml
   ```
3. Submit the repository at **[https://ca.unraid.net/submit/new](https://ca.unraid.net/submit/new)** (or via the Unraid Forums Community Applications Template Repository thread), pointing CA to `https://github.com/AlexaBrett/cookerer` (branch `main`). Note that CA scans `.xml` files in the submitted repository, so keep non-template `.xml` files out of the repo.

> **Tip:** If you later host multiple Unraid app templates in a dedicated `AlexaBrett/unraid-templates` repository, copy `unraid/cookerer.xml` there and update its `<TemplateURL>` to match the new raw URL.
