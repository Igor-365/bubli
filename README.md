# BubllIgor — bulles photo à 360°

Appli web (PWA) : on se place au centre d'un lieu, on tourne sur soi avec le téléphone,
BubllIgor prend les photos toute seule grâce au gyroscope, les assemble en une image 360°
(équirectangulaire), et on s'y promène à la souris, au doigt ou en bougeant le téléphone.

- **Capture guidée** : 30 points à viser (tour à hauteur des yeux, en haut, en bas, plafond, sol), déclenchement automatique quand le téléphone est immobile sur le point.
- **Assemblage** sur le téléphone (WebGL2), réglable après coup (« Ajuster » → champ de l'appareil).
- **Visionneuse** : glisser pour regarder, molette ou pincement pour zoomer, mode « Mouvement » sur téléphone.
- **Partage** : image 360° `.jpg` avec métadonnées sphériques (Facebook, Google Photos…), page web autonome `.html`,
  ou bulle publiée dans `bulles/` et visible à l'adresse `…/?b=nom`.

Tout reste sur l'appareil (IndexedDB) tant qu'on ne partage pas.

Fichiers : `index.html` (écrans), `app.js` (capture, galerie, partage), `stitch.js` (assemblage), `viewer.js` (visionneuse autonome), `tests/stitch-test.html` (test d'assemblage sur un panorama de référence).
