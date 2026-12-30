# Tizen Notifier pour Home Assistant

Intégration personnalisée Home Assistant pour **tizen-notifier** : elle pilote l'application
`TizNotify1.notifier` des TV Samsung Tizen (surimpressions, tableaux de bord, vidéo) depuis l'interface
Home Assistant, sans package YAML.

Elle remplace le package `ha/tizen_notifier.yaml` du projet `tizen-notifier` par :

- une configuration par TV dans l'interface (adresse, jeton, ports, URL de Home Assistant) ;
- des entités par TV (en ligne, messages actifs, dernière action, boutons d'action) ;
- des services avec réponse et ciblage par appareil ou entité ;
- la prise en charge des callbacks de la TV (boutons, Retour, délai, fermeture).

L'application sur la TV n'est pas modifiée : l'intégration appelle son API HTTP (port 9123) et l'API de la
TV (port 8001). Prérequis côté TV : l'application installée avec son jeton, et l'adresse de Home Assistant
dans `ALLOW` (déjà nécessaires pour le package YAML).

## Installation

### HACS (dépôt personnalisé)

1. Publiez ce dossier dans un dépôt Git (GitHub ou Gitea), ou poussez-le tel quel.
2. Dans HACS : **Intégrations** → menu ⋮ → **Dépôts personnalisés** → ajoutez l'URL du dépôt, catégorie
   **Integration**.
3. Installez **Tizen Notifier**, puis redémarrez Home Assistant.

### Manuelle

Copiez `custom_components/tizen_notifier/` dans `/config/custom_components/tizen_notifier/` de Home
Assistant, puis redémarrez.

## Configuration

**Paramètres** → **Appareils et services** → **Ajouter une intégration** → **Tizen Notifier**.

| Champ | Défaut | Rôle |
|---|---|---|
| Adresse IP ou nom de la TV | — | IP de la TV (doit être sur `ALLOW` dans l'autre sens : c'est la TV qui est appelée) |
| Port du notifier | 9123 | Port HTTP de l'application |
| Jeton de la TV | — | Contenu de `TOKEN_FILE` (`secrets/token-<tv>` du projet) |
| Port de l'API TV | 8001 | Pour redémarrer l'app et lire l'état d'alimentation |
| URL de Home Assistant vue par la TV | `get_url()` | Ex. `http://192.168.0.20:8123`. Sert aux images de caméras, aux chemins `/local` et aux callbacks. Doit être dans `ALLOW` |
| Intervalle (s) | 15 | Fréquence d'interrogation de `/info` |

La configuration est validée à l'enregistrement : `GET /info` avec le jeton doit répondre 200. Si
l'application est fermée et la TV allumée, elle est d'abord lancée via l'API TV (port 8001), puis la
validation est relancée. Une TV éteinte n'est jamais rallumée.
Les options se modifient ensuite via **Configurer** sur l'intégration (l'entrée est rechargée).

Ajoutez une entrée par TV. Chaque TV est un appareil distinct.

## Entités créées (par TV)

| Entité | Type | Rôle |
|---|---|---|
| `binary_sensor.<tv>_notifier_online` | Connectivité | L'app répond sur `/health` ; attributs : version, build, alimentation TV, erreur |
| `sensor.<tv>_active_messages` | Capteur | Nombre de messages affichés ; attributs : ids actifs, `allow`, capacités, sessions de tableaux de bord, uptime… |
| `event.<tv>_last_action` | Événement | Dernier callback reçu : `button`, `back`, `timeout`, `dismissed` (attributs : id, action, data) |
| `button.<tv>_run_self_test` | Bouton | `POST /selftest` |
| `button.<tv>_close_all_messages` | Bouton | `POST /dismiss {all:true}` |
| `button.<tv>_restart_app` | Bouton | Relance l'app via `:8001` (TV allumée seulement) |
| `button.<tv>_refresh` | Bouton | Rafraîchit l'état |

Un événement Home Assistant `tizen_notifier_callback` est aussi émis à chaque callback
(`{entry_id, id, action, data}`), utilisable dans les automatisations.

## Panneau dans la barre latérale

L'intégration ajoute un panneau **Tizen Notifier** dans la barre latérale de Home Assistant
(`/tizen-notifier`). Il sert à composer un message, voir son rendu sur un écran TV 1920×1080 et
l'envoyer sur une TV.

- **Formulaire** : éditeur de nœuds (un nœud à la fois : `text`, `box`, `image`, `gif`, `lottie`,
  `progress`, `video`, `mjpeg`, `button`, `nui:`) avec les champs de `usage.md`, plus position,
  durée, largeur, niveau, son ou voix TTS. Un nœud `button` devient une `box` avec `action` et un
  texte enfant. Le payload est construit à partir des nœuds et de leurs coordonnées. L'aperçu et
  la requête `/notify` se mettent à jour pendant la saisie.
- **JSON / payload** : éditeur de la requête `/notify` complète (tous les nœuds de `usage.md` :
  dégradés, ombres, images, GIF, Lottie, `nui:`, animations, boutons, focus, barre de progression…).
  Le bouton **Charger l'exemple complet** charge l'exemple « toutes les options » du projet
  `tizen-notifier`, le bouton **Copier depuis le formulaire** convertit le formulaire en JSON, et
  **Formater** remet le JSON en forme. Les erreurs de syntaxe et l'absence de `root` sont signalées.
- **Aperçu** : même moteur de rendu que le simulateur (texte avec contour et ombre, ellipse,
  Lottie, `nui:TextLabel`, animations, focus des boutons, barre de progression).
- **Envoyer sur la TV** appelle le service `tizen_notifier.notify` sur la TV choisie (le mode JSON
  passe par le champ `payload`).
- **Modèles** : les `{{ ... }}` et `{% ... %}` des textes (formulaire et JSON) sont calculés par
  Home Assistant, pour l'aperçu et pour l'envoi.
- **Sauvegarde** : les champs, les nœuds, le mode et le JSON sont enregistrés automatiquement dans
  le navigateur (`localStorage`). Le bouton **Réinitialiser au défaut** efface cette sauvegarde et
  remet le formulaire et les nœuds par défaut (dont les boutons « Déverrouiller » et « Ignorer »).


Pour une TV fermée, l'option « Lancer l'app si elle est fermée » envoie `ensure: true` (la TV n'est
jamais rallumée).

## Services

Tous les services acceptent une **cible** (appareil ou entité de l'intégration). En YAML seulement, `tv`
(nom de la TV ou IP) et `entry_id` sont aussi acceptés ; ces deux champs ne sont pas affichés dans
l'interface. Sans cible, si une seule TV est configurée, elle est utilisée. Tous renvoient la réponse JSON
de la TV (`response_variable`).

| Service | Rôle |
|---|---|
| `tizen_notifier.notify` | Affiche un message (carte prête à l'emploi ou `payload` complet ; les modèles `{{ }}` sont calculés) |
| `tizen_notifier.render` | Calcule un modèle et retourne le texte (`template`, `variables`) |
| `tizen_notifier.dismiss` | Ferme un message (`id`) ou tous (`all: true`) |
| `tizen_notifier.update` | Modifie des nœuds nommés d'un message affiché (`id`, `nodes`, `duration`) |
| `tizen_notifier.dashboard_start` | Démarre un tableau de bord (`dashboard`, `view`, `options`) |
| `tizen_notifier.dashboard_stop` | Arrête une session (`id`, `all`) |
| `tizen_notifier.selftest` | Teste les fonctions supportées par la TV |
| `tizen_notifier.restart` | Relance l'application (TV allumée) |
| `tizen_notifier.set_allow` | Remplace la liste `allow` de la TV |
| `tizen_notifier.get_log` | Renvoie les dernières lignes de journal (`lines`) |
| `tizen_notifier.play` | Lit une vidéo via le relais (`src`, `start`, `volume`, `w`, `h`…) |

Champs principaux de `notify` : `title`, `message`, `image` (`camera.*`, `/local/...` ou URL autorisée),
`refresh_ms`, `duration`, `anchor`, `w` (largeur de la fenêtre, 200–1920), `level` (`base`, `medium`,
`high`, `top`), `sound` + `volume` (0–1, élevé au cube avant envoi), `tts` (texte dit par
la synthèse vocale de Home Assistant ; `tts_engine`, `tts_language`, `tts_options` sont optionnels ; `tts`
remplace `sound` ; volume par défaut 1.0 pour la parole ; l'hôte de Home Assistant doit être dans `allow`),
`buttons`
(libellés ou `{id, label}`), `webhook_id`, `event` (callback vers le webhook intégré), `id`, `markup`,
`timeout`, `data`, `ensure` (démarre l'app si besoin, ne rallume jamais la TV, défaut vrai), `payload`
(requête `/notify` complète, prioritaire). Le comportement reprend exactement `script.tizen_notify` du
package YAML.

### Exemples

Message simple avec caméra et boutons, avec réponse :

```yaml
action: tizen_notifier.notify
target:
  device_id: <id_de_la_tv>
data:
  title: Front door
  message: Someone is at the door
  image: camera.front_door
  refresh_ms: 400
  duration: 20
  buttons: [Unlock, Ignore]
  event: true
response_variable: r
```

Message avec une voix (TTS) :

```yaml
action: tizen_notifier.notify
target:
  device_id: <id_de_la_tv>
data:
  title: Porte d'entrée
  message: Quelqu'un sonne
  tts: Quelqu'un sonne à la porte d'entrée
  tts_engine: tts.piper
  tts_language: fr_FR
  volume: 1.0
```

Réagir à un bouton (événement de l'entité) :

```yaml
triggers:
  - trigger: state
    entity_id: event.salon_last_action
    to: button
actions:
  - action: persistent_notification.create
    data:
      title: TV
      message: "{{ state_attr('event.salon_last_action', 'action') }} (id {{ state_attr('event.salon_last_action', 'id') }})"
```

Ou par webhook externe, comme avant : `webhook_id: tv_front_door_buttons` (le webhook doit exister dans
Home Assistant).

Tableau de bord :

```yaml
action: tizen_notifier.dashboard_start
target:
  device_id: <id_de_la_tv>
data:
  dashboard: dashboard-salon
  options: {}
```

(utilisez `options:` pour `art_mode`, `theme`, `scale`, `persist`, etc.)

Mise en page personnalisée complète : passez `payload` (voir `usage.md` du projet `tizen-notifier`).

## Migration depuis le package YAML

Le package `ha/tizen_notifier.yaml` n'est pas converti automatiquement. Voici la correspondance à faire à la
main :

| Package YAML | Intégration Tizen Notifier |
|---|---|
| `rest_command.tizen_notifier_<tv>` + secret `tizen_notifier_<tv>_auth` | Une entrée par TV (adresse et jeton dans l'interface) |
| `script.tizen_notify` (champs `title`, `message`, `image`, `buttons`, `sound`…) | Service `tizen_notifier.notify` (mêmes champs) |
| `script.tizen_notify_dismiss` | Service `tizen_notifier.dismiss` |
| `script.tizen_dashboard` (action `start` / `stop`) | Services `tizen_notifier.dashboard_start` / `tizen_notifier.dashboard_stop` |
| `script.tizen_notifier_ensure` | Automatique dans `notify` et `dashboard_start` (`ensure: true` par défaut) ; sinon service `tizen_notifier.restart` |
| Champ `tv: living_room` (clé de `tvs`) | `target:` sur l'appareil ou l'entité de la TV, ou `tv: <nom ou IP>` |
| `webhook_id` externe | `webhook_id` (inchangé) ou `event: true` pour le webhook intégré (entité événement + événement `tizen_notifier_callback`) |
| Clé `tv` dans les sélecteurs des scripts | Plus besoin : une entrée par TV dans l'interface |
| Secret `tizen_notifier_<tv>_auth` | Supprimé : le jeton est dans les options de la TV |

Étapes :

1. Installez l'intégration et ajoutez chaque TV (même adresse et même jeton que `secrets.yaml`).
2. Remplacez les appels aux scripts par les services `tizen_notifier.*`, avec `target:` sur la TV.
   Exemple, avant / après :

   ```yaml
   # Avant (package)
   action: script.tizen_notify
   data:
     tv: living_room
     title: Front door
     message: Someone is at the door
     image: camera.front_door
     buttons: [Unlock, Ignore]
   response_variable: r
   ```

   ```yaml
   # Après (intégration)
   action: tizen_notifier.notify
   target:
     device_id: <id_de_la_tv>
   data:
     title: Front door
     message: Someone is at the door
     image: camera.front_door
     buttons: [Unlock, Ignore]
   response_variable: r
   ```

3. Supprimez `ha/tizen_notifier.yaml` de `/config/packages/` (sinon les scripts et `rest_command` restent en
double).
4. Supprimez les secrets `tizen_notifier_<tv>_auth` de `secrets.yaml`.
5. Redémarrez Home Assistant.

## Fichiers

| Chemin | Rôle |
|---|---|
| `custom_components/tizen_notifier/` | L'intégration (config flow, coordonnateur, entités, services) |
| `custom_components/tizen_notifier/services.yaml` | Description des services pour l'interface |
| `custom_components/tizen_notifier/translations/` | Textes en anglais et en français |
| `custom_components/tizen_notifier/panel.py` | Enregistre le panneau de la barre latérale et ses fichiers |
| `custom_components/tizen_notifier/frontend/` | Panneau (générateur, aperçu, Lottie, exemple complet) |
| `hacs.json` | Métadonnées HACS |

## Limites connues

- Une TV éteinte tue l'application (comportement de la TV) : `notify` la relance uniquement si la TV
  répond `PowerState: on` ; il ne l'allume jamais.
- Les images de caméras passent par `/api/camera_proxy/<entité>?token=...` : le jeton tourne, donc un
  `refresh_ms` très long peut cesser de s'actualiser.
- Les tableaux de bord sur la TV demandent une compilation de l'app avec `HA_URL` et `HA_TOKEN_FILE`
  (jeton d'un utilisateur non administrateur). L'intégration ne fournit pas ce jeton.
- L'intégration n'a pas été exécutée dans une instance Home Assistant réelle lors de sa création :
  vérifiez le flux de configuration et un appel `notify` sur votre installation.
