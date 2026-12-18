# Infinity Clash — site web

Jeu de cartes dans le navigateur. Hébergé sur **Vercel**, données et comptes sur **Supabase**.

## Ce que contient ce dossier
| Fichier | Rôle |
|---|---|
| `index.html` | Le jeu complet |
| `backend.js` | Le lien entre le jeu et Supabase (base de données, connexion, illustrations) |
| `vercel.json` | Réglages Vercel (les illustrations `/_blob/…` sont servies depuis Supabase Storage) |
| `supabase/schema.sql` | Tables, sécurité et stockage à créer dans Supabase |

## Mise en place (une seule fois)

### 1. Supabase
1. Crée le projet sur supabase.com (région West EU / Paris).
2. **SQL Editor → New query** → colle tout `supabase/schema.sql` → **Run**.
3. **Authentication → URL Configuration** :
   - *Site URL* : l'adresse Vercel (ex. `https://infinity-clash.vercel.app`)
   - *Redirect URLs* : ajoute la même adresse, plus `http://localhost:3000` si besoin.

### 2. Connexion Discord
1. discord.com/developers/applications → **New Application** → « Infinity Clash ».
2. **OAuth2** → copie *Client ID* et *Client Secret* (Reset Secret).
3. **OAuth2 → Redirects** → ajoute `https://<TON-PROJET>.supabase.co/auth/v1/callback`.
4. Supabase → **Authentication → Providers → Discord** → active, colle Client ID + Secret → Save.

### 3. Connexion Google
1. console.cloud.google.com → nouveau projet « Infinity Clash ».
2. **APIs & Services → OAuth consent screen** → External, nom de l'app, ton email → publie.
3. **Credentials → Create credentials → OAuth client ID** → *Web application*
   - *Authorized redirect URIs* : `https://<TON-PROJET>.supabase.co/auth/v1/callback`
4. Supabase → **Authentication → Providers → Google** → active, colle Client ID + Secret → Save.

### 4. Vercel
1. Mets ce dossier sur GitHub (nouveau dépôt `infinity-clash`).
2. vercel.com → **Add New → Project** → importe le dépôt → *Framework : Other* → **Deploy**.
3. Chaque modification poussée sur GitHub est mise en ligne automatiquement.

### 5. Devenir admin
1. Ouvre le site, connecte-toi (Discord ou Google).
2. Supabase → SQL Editor → lance :
   ```sql
   insert into public.admins (uid)
   select id from auth.users order by created_at limit 1
   on conflict do nothing;
   ```
3. Recharge le site : tu as accès à l'éditeur de cartes et aux stats.

### 6. Récupérer les illustrations de la version claude.ai
Jeu → **Voir les cartes → 💾 Sauvegarde → 📥 Importer le zip de migration** → choisis le zip exporté depuis claude.ai.

## Les joueurs de la bêta
Ils gardent leur progression avec leur **code joueur** (Profil → « Déjà un profil ? »), puis se connectent pour la sauvegarder dans leur compte.
