const { test, expect } = require('@playwright/test');
const fs = require('fs');
const path = require('path');
const { RACINE, PAGE, ATELIER_SEMAINE_PASSEE, poser } = require('./aide');

const lire = f => fs.readFileSync(path.join(RACINE, f), 'utf8');

// Ouvre la page et surveille la console : toute erreur fait échouer le test qui l'a provoquée.
async function ouvrir(page) {
  const erreurs = [];
  page.on('pageerror', e => erreurs.push('pageerror: ' + e.message));
  page.on('console', m => {
    // En file:// le manifeste, les icônes et le service worker ne se chargent pas : ces échecs de
    // ressource ne disent rien du code. On ne retient que les erreurs JavaScript.
    if (m.type() === 'error' && !/Failed to load resource|ServiceWorker|manifest/i.test(m.text()))
      erreurs.push('console: ' + m.text());
  });
  await page.goto(PAGE, { waitUntil: 'load' });
  await page.waitForTimeout(400);
  // les 3 écrans du premier jour ne s'ouvrent que dans le test qui les vérifie (03/11/2026)
  await page.evaluate(() => { try { J0_MONTRE = true; } catch (e) {} });
  return erreurs;
}
// Le samedi de la semaine passée et un jour de la semaine prochaine, calculés depuis aujourd'hui
// dans le fuseau du test : aucune date n'est figée dans les tests.
function jours() {
  const d = new Date();
  const lundi = new Date(d); lundi.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  const iso = x => x.getFullYear() + '-' + String(x.getMonth() + 1).padStart(2, '0') + '-' + String(x.getDate()).padStart(2, '0');
  const samedi = new Date(lundi); samedi.setDate(lundi.getDate() - 2);      // samedi de la semaine passée
  const dm = new Date(lundi); dm.setDate(lundi.getDate() + 12);            // une DM à venir
  return { samedi: iso(samedi), dm: iso(dm) };
}

/* ------------------------------------------------------------------ */
test.describe('Le fichier publié', () => {
  test('index.html est engendré depuis template.html', () => {
    const tpl = lire('template.html'), idx = lire('index.html');
    expect(tpl).toContain('__CENC__');
    expect(idx).not.toContain('__CENC__');
    expect(idx.length).toBe(tpl.length - 4);           // « __CENC__ » (8) remplacé par « null » (4)
    expect(idx).toContain('<title>');
  });

  test('audit de confidentialité : rien de nominatif en clair', () => {
    const idx = lire('index.html');
    expect(idx).not.toMatch(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i);
    expect(idx).not.toMatch(/(?<!\d)0[1-9](?:[ .-]?\d\d){4}(?!\d)/);
    expect(idx.toLowerCase()).not.toContain('forman_id');   // refusé par l'audit d'update.py
  });

  test('aucune date calendaire ne passe par toISOString (régression du 14/09/2026)', () => {
    // toISOString() rend la date en UTC : à Paris, minuit local vaut 22 h la veille, donc toute
    // date ainsi calculée reculait d'un jour. Le portail passe par isoJour(), sur l'heure locale.
    expect(lire('template.html')).not.toContain('toISOString().slice(0,10)');
  });

  test('aucune lecture filtrée sur SBUSER.id : une fiche peut avoir plusieurs adresses (24/09/2026)', () => {
    // Deux adresses = deux comptes Supabase pour une même personne. Les données par compte
    // (etat, membres_vues, surveillances, victoires_bravos) sont rangées sous le compte de
    // référence mon_uid() : la RLS les filtre, un .eq('user_id', SBUSER.id) les rendrait vides
    // à la deuxième adresse.
    expect(lire('template.html')).not.toMatch(/\.eq\(\s*'user_id'\s*,\s*SBUSER\.id\s*\)/);
  });
});

/* ------------------------------------------------------------------ */
test.describe('Démarrage', () => {
  test('l’écran de connexion s’affiche sans erreur', async ({ page }) => {
    const erreurs = await ouvrir(page);
    await expect(page.locator('#lock')).toBeVisible();
    await expect(page.locator('#lockGoogle')).toHaveCount(1);
    expect(erreurs).toEqual([]);
  });

  test('chaque onglet déclaré a sa section, son entrée de menu et un slug lisible', async ({ page }) => {
    await ouvrir(page);
    const r = await page.evaluate(() => TABS.map(t => ({
      t,
      section: !!document.getElementById('v-' + t),
      // 01/11/2026 : Réunions d'équipe, Formations et Événements sont des sous-onglets de « Autres événements »
      bouton: !!document.querySelector('nav.tabs [data-v="' + t + '"]:not([data-autres]), [data-aut="' + t + '"]'),
      slug: TAB_SLUG[t],
      // le nom complet de l'onglet est son title ; .l peut être abrégé (Parcours / Parcours Découverte)
      nom: (document.querySelector('nav.tabs [data-v="' + t + '"]:not([data-autres])') || {}).title
        || (document.querySelector('[data-aut="' + t + '"]') || {}).textContent || '',
    })));
    for (const o of r) {
      expect(o.section, 'section manquante pour ' + o.t).toBe(true);
      expect(o.bouton, 'entrée de menu manquante pour ' + o.t).toBe(true);
      // le slug reprend le nom de l'onglet en minuscules avec des tirets (règle du 14/09/2026)
      const attendu = o.nom.trim().toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
        .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
      expect(o.slug, 'slug inattendu pour ' + o.t).toBe(attendu);
    }
  });
});

/* ------------------------------------------------------------------ */
test.describe('Dates', () => {
  for (const tz of ['Europe/Paris', 'UTC', 'America/New_York', 'Pacific/Auckland']) {
    test('le lundi de la semaine est un lundi — ' + tz, async ({ browser }) => {
      const ctx = await browser.newContext({ timezoneId: tz });
      const page = await ctx.newPage();
      const erreurs = await ouvrir(page);
      const r = await page.evaluate(() => {
        const l = mmSemCour();
        return {
          lundi: l,
          jour: new Date(l + 'T00:00:00').getDay(),        // 1 = lundi
          today: todayIso,
          allerRetour: vAddDays(vAddDays(todayIso, -7), 7),
          veille: vAddDays(todayIso, -1),
        };
      });
      expect(r.jour, 'mmSemCour() ne tombe pas un lundi en ' + tz).toBe(1);
      expect(r.allerRetour).toBe(r.today);
      expect(r.veille).not.toBe(r.today);
      expect(erreurs).toEqual([]);
      await ctx.close();
    });
  }
});

/* ------------------------------------------------------------------ */
test.describe('Mail Manager', () => {
  test('le bloc automatique est calculé au rendu, même sans rien avoir enregistré (régression du 14/09/2026)', async ({ page }) => {
    const erreurs = await ouvrir(page);
    const j = jours();
    const atelier = ATELIER_SEMAINE_PASSEE.map(v => v === '@@SAMEDI@@' ? j.samedi : v);
    await poser(page, { atelier, dm: j.dm });
    const r = await page.evaluate(() => {
      showTab('mm'); showMMSub('moi'); buildMM();
      const t = document.getElementById('mmMoi').textContent;
      return {
        session: t.includes('Clefs de la communication'),
        statut: t.includes('BEMAN'),
        parrain: t.includes('Parrain Test'),
        objectifsForman: t.includes('8 / 13'),
        auto: MM.donnees.auto ? MM.donnees.auto.sp.length : -1,
      };
    });
    expect(r.session, 'la session de la semaine passée n’apparaît pas').toBe(true);
    expect(r.statut).toBe(true);
    expect(r.parrain).toBe(true);
    expect(r.objectifsForman).toBe(true);
    expect(r.auto).toBe(1);
    expect(erreurs).toEqual([]);
  });

  test('un filleul déjà adhérent n’est pas compté comme invité (règle du 14/09/2026)', async ({ page }) => {
    await ouvrir(page);
    const j = jours();
    // DM posée au samedi passé : depuis le 28/09/2026, une séance à venir ne compte plus sur l'exercice.
    await poser(page, { atelier: ATELIER_SEMAINE_PASSEE.map(v => v === '@@SAMEDI@@' ? j.samedi : v), dm: j.samedi });
    const r = await page.evaluate(() => { const a = mmAuto(mmSemCour()); return { inv: a.inv, noms: a.invN, fil: a.fil, adh: a.filadh }; });
    expect(r.fil).toBe(2);
    expect(r.adh).toBe(1);
    expect(r.inv.dm, 'le filleul adhérent est compté à tort').toBe(1);
    expect(r.noms.dm).toEqual(['Filleul NonAdherent']);
  });

  // Régression du 27/10/2026 : « + Ajouter une souscription » (et ×) appelaient buildMM(), qui
  // repliait les encadrés remplis en pleine saisie d'une vente. Seul le tableau doit bouger.
  test('ajouter / retirer une souscription ne replie pas le formulaire', async ({ page }) => {
    const erreurs = await ouvrir(page);
    const j = jours();
    await poser(page, { atelier: ATELIER_SEMAINE_PASSEE.map(v => v === '@@SAMEDI@@' ? j.samedi : v), dm: j.dm });
    const r = await page.evaluate(() => {
      MM.donnees.p = { r1: 3, r2: 1 };
      MM.donnees.sous = [{ t: 'Assurance Vie', vi: 12000, vp: 150 }];
      MM.donnees.prod = { va: 42000, vaec: 12000, clients: 9 };
      MM_TOUT = false; showMMSub('moi'); buildMM();
      // Florian a tout déplié et marque l'élément : un redessin complet le remplacerait.
      const secs = () => [...document.querySelectorAll('#mmMoi details.mm-sec')];
      secs().forEach(d => d.open = true);
      const temoin = secs()[0]; temoin.dataset.temoin = '1';
      const lignes = () => document.querySelectorAll('#mmSousBox tbody tr:not(.tot) select').length;
      document.querySelectorAll('section.view').forEach(v => v.classList.remove('on'));
      const vm = document.getElementById('v-mm'); vm.classList.add('on'); vm.hidden = false;
      document.querySelector('[data-mmsadd]').click();
      const apresAjout = { lignes: lignes(), ouvertes: secs().every(d => d.open),
        meme: !!document.querySelector('[data-temoin]'),
        focus: document.activeElement && document.activeElement.dataset.mm };
      document.querySelector('[data-mmsdel="0"]').click();
      const apresSuppr = { lignes: lignes(), ouvertes: secs().every(d => d.open),
        meme: !!document.querySelector('[data-temoin]'), reste: MM.donnees.sous.length,
        total: document.getElementById('mmSousN').textContent };
      return { apresAjout, apresSuppr };
    });
    expect(r.apresAjout.lignes, 'une ligne de plus').toBe(2);
    expect(r.apresAjout.ouvertes, 'les encadrés restent ouverts après l’ajout').toBe(true);
    expect(r.apresAjout.meme, 'le formulaire n’est pas redessiné').toBe(true);
    expect(r.apresAjout.focus, 'le curseur va sur le produit de la nouvelle ligne').toBe('sous.1.t');
    expect(r.apresSuppr.lignes).toBe(1);
    expect(r.apresSuppr.reste).toBe(1);
    expect(r.apresSuppr.ouvertes, 'les encadrés restent ouverts après la suppression').toBe(true);
    expect(r.apresSuppr.meme).toBe(true);
    expect(r.apresSuppr.total).toBe('1 souscription');
    expect(erreurs).toEqual([]);
  });

  // 27/10/2026 : ALPSI (agent lié) et CIF sur deux lignes ; Séminaire Toulouse = une plage de 3 jours, sans ORIAS.
  test('mes habilitations : ALPSI et CIF séparés, séminaire Toulouse en plage de dates', async ({ page }) => {
    const erreurs = await ouvrir(page);
    const j = jours();
    await poser(page, { atelier: ATELIER_SEMAINE_PASSEE.map(v => v === '@@SAMEDI@@' ? j.samedi : v), dm: j.dm });
    const r = await page.evaluate(() => {
      document.querySelectorAll('section.view').forEach(v => v.classList.remove('on'));
      const vm = document.getElementById('v-mm'); vm.classList.add('on'); vm.hidden = false;
      showMMSub('hab'); buildMM();
      const box = document.getElementById('mmHab') || vm;
      const libs = [...box.querySelectorAll('.mm-tbl tbody tr td:first-child')].map(t => t.textContent.trim());
      const du = box.querySelector('input[data-mm="hab.tls.du"]');
      const au = box.querySelector('input[data-mm="hab.tls.au"]');
      const orias = box.querySelector('[data-mm^="hab.tls.o"], [data-mm="hab.tls.s"]');
      du.value = '2026-12-30'; du.dispatchEvent(new Event('input', { bubbles: true }));
      // CIF : examen CIF, examen AMF et ORIAS ; toutes les dates passent par un sélecteur
      const types = [...box.querySelectorAll('input[data-mm^="hab."]')].filter(i => /\.(d|o|amf|du|au)$/.test(i.dataset.mm)).map(i => i.type);
      const cif = ['d', 'amf', 'o'].map(c => !!box.querySelector('input[type=date][data-mm="hab.cif.' + c + '"]'));
      const amf = box.querySelector('input[data-mm="hab.cif.amf"]');
      amf.value = '2026-11-05'; amf.dispatchEvent(new Event('input', { bubbles: true }));
      MM.donnees.hab.cif.s = 'ok';
      const txt = mmTexte(MM.donnees, 'Moi', MM_SEM);
      // une date saisie avant les sélecteurs (JJ/MM/AAAA) est relue ; une saisie libre reste visible
      MM.donnees.hab.mia = { s: 'ok', d: '15/09/2026', o: 'en cours' }; buildMM();
      const mia = box.querySelector('input[data-mm="hab.mia.d"]').value;
      const vieux = box.querySelector('input[data-mm="hab.mia.o"]').parentNode.textContent;
      return { libs, au: au.value, data: MM.donnees.hab.tls, orias: !!orias, txt, types: [...new Set(types)], cif, amf: MM.donnees.hab.cif.amf, mia, vieux };
    });
    expect(r.libs).toContain('ALPSI (agent lié)');
    expect(r.libs).toContain('CIF');
    expect(r.libs).not.toContain('ALPSI / CIF');
    expect(r.libs).toContain('Séminaire Toulouse');
    expect(r.orias, 'ni statut ni ORIAS pour le séminaire').toBe(false);
    expect(r.au, 'la fin se remplit à J+2, en passant l’année').toBe('2027-01-01');
    expect(r.types, 'toutes les dates sont des sélecteurs').toEqual(['date']);
    expect(r.cif, 'CIF : examen CIF, examen AMF, ORIAS').toEqual([true, true, true]);
    expect(r.amf, 'stockée au même format que les autres dates').toBe('05/11/2026');
    expect(r.txt).toContain('examen AMF 05/11/2026');
    expect(r.mia).toBe('2026-09-15');
    expect(r.vieux).toContain('en cours');
    expect(r.data).toEqual({ du: '30/12/2026', au: '01/01/2027' });
    expect(r.txt).toContain('Séminaire Toulouse : du 30/12/2026 au 01/01/2027');
    expect(erreurs).toEqual([]);
  });

  // 27/10/2026 : un parrain dont un filleul DIRECT a déclaré des objectifs voit l'action de les valider.
  test('accueil : valider les objectifs en attente de mes filleuls directs', async ({ page }) => {
    const erreurs = await ouvrir(page);
    const j = jours();
    await poser(page, { atelier: ATELIER_SEMAINE_PASSEE.map(v => v === '@@SAMEDI@@' ? j.samedi : v), dm: j.dm });
    const r = await page.evaluate(() => {
      BASE = 'https://reseau.test/#/auth/';
      const act = () => document.querySelector('#homeActions .sact[data-act^="objatt:"]');
      EXTRA = {}; buildActions();
      const sans = !!act();
      // un petit-filleul (pas direct) en attente ne compte pas
      byId.set(40001, { id: 40001, name: 'Petit Filleul', parrain: 'Filleul Adherent' });
      children.set(norm('Filleul Adherent'), [byId.get(40001)]);
      EXTRA = { '30004': { oatt: 3 }, '40001': { oatt: 2 } };
      buildActions();
      const a = act();
      const res = a && { href: a.getAttribute('href'), cible: a.getAttribute('target'), txt: a.textContent.replace(/\s+/g, ' ') };
      a.addEventListener('click', e => e.preventDefault());   // pas de nouvel onglet pendant le test
      a.click();
      const coche = act().classList.contains('fait');
      // un nouvel objectif déclaré relance l'action
      EXTRA['30004'].oatt = 4; buildActions();
      const relance = !act().classList.contains('fait');
      return { sans, res, coche, relance };
    });
    expect(r.sans, 'aucune action sans objectif en attente').toBe(false);
    expect(r.res.href).toBe('https://reseau.test/#/auth/notifications/objectifs');
    expect(r.res.cible).toBe('_blank');
    expect(r.res.txt).toContain('Valider les objectifs de Filleul Adherent');
    expect(r.res.txt).toContain('3 objectifs en attente');
    expect(r.res.txt).not.toContain('Petit Filleul');
    expect(r.coche, 'cocher l’action la marque faite pour la semaine').toBe(true);
    expect(r.relance, 'un nouvel objectif déclaré relance l’action').toBe(true);
    expect(erreurs).toEqual([]);
  });

  test('le formulaire, le mur, les objectifs et l’export texte se rendent', async ({ page }) => {
    const erreurs = await ouvrir(page);
    const j = jours();
    await poser(page, { atelier: ATELIER_SEMAINE_PASSEE.map(v => v === '@@SAMEDI@@' ? j.samedi : v), dm: j.dm });
    const r = await page.evaluate(() => {
      MM.donnees.p = { r1: 3, r2: 1 };
      MM.donnees.sous = [{ t: 'Assurance Vie', vi: 12000, vp: 150 }, { t: 'PER', vi: 5000, vp: 0 }];
      MM.donnees.prod = { va: 42000, vaec: 12000, clients: 9 };
      MM_MUR = [{ membre_id: 20028, nom: 'Moi Test', participe: true, statut: 'publie',
                  publie_le: new Date().toISOString(), serie: 3 }];
      MM_LIGNES = [{ membre_id: 20028, donnees: JSON.parse(JSON.stringify(MM.donnees)), statut: 'publie' }];
      showMMSub('moi'); buildMM();
      const form = document.getElementById('mmMoi').textContent;
      showMMSub('mur'); buildMM();
      const mur = document.getElementById('mmMur').textContent;
      showMMSub('obj'); buildMM();
      const obj = document.getElementById('mmObj').textContent;
      MM_LU = { id: 20028, nom: 'Moi Test', ligne: MM_LIGNES[0], prive: 'un mot', obj: MM_OBJ };
      showMMSub('mur'); buildMM();
      const fiche = document.getElementById('mmMur').textContent;
      const plat = x => x.replace(/\s+/g, ' ');
      return {
        totalSouscriptions: plat(form).includes('2 souscriptions') && plat(form).includes('17 000 €'),
        mur: mur.includes('Moi Test') && mur.includes('3 sem.'),
        objectifs: obj.includes('31 décembre') && obj.includes('R0 par semaine'),
        ficheDepliee: fiche.includes('Assurance Vie') && !document.querySelector('#mmMur details.mm-sec'),
        texte: plat(mmTexte(MM.donnees, 'Moi Test', MM_SEM)),
      };
    });
    expect(r.totalSouscriptions).toBe(true);
    expect(r.mur).toBe(true);
    expect(r.objectifs).toBe(true);
    expect(r.ficheDepliee, 'la lecture d’un mail manager doit être dépliée, pas en accordéon').toBe(true);
    expect(r.texte).toContain('Souscriptions :');
    expect(r.texte).toContain('Total : 17 000 €');
    expect(r.texte).not.toContain('un mot');   // le mot à la lignée ne sort jamais dans le texte copié
    expect(erreurs).toEqual([]);
  });
});

/* ------------------------------------------------------------------ */
test.describe('Identité', () => {
  test('ma progression est demandée avec un filtre explicite, jamais par limit(1) (régression du 14/09/2026)', async ({ page }) => {
    // La règle de lecture de membres_parcours est « est_admin() OU ma ligne » : pour un
    // administrateur, un limit(1) sans filtre renvoie la progression de n'importe qui.
    await ouvrir(page);
    const r = await page.evaluate(async () => {
      const appels = [];
      const faux = {
        rpc: async (n) => { appels.push('rpc:' + n); return n === 'mon_membre_id' ? { data: 4242 } : { data: [] }; },
        from: (t) => {
          const q = { _t: t };
          q.select = () => q;
          q.eq = (col, val) => { appels.push('eq:' + t + '.' + col + '=' + val); return q; };
          q.in = () => q; q.order = () => q;
          q.limit = () => { appels.push('limit:' + t); return q; };
          q.maybeSingle = async () => ({ data: t === 'membres_parcours'
            ? { membre_id: 4242, donnees: { statut: 'ROLE_BEMAN', etapes: {} } } : null });
          return q;
        },
      };
      SB = faux; SBUSER = { id: 'u', email: 'x' }; MOI_ID = null;
      await chargerParcours();
      return { appels, moi: MOI_ID };
    });
    expect(r.appels).toContain('rpc:mon_membre_id');
    expect(r.appels).toContain('eq:membres_parcours.membre_id=4242');
    expect(r.appels.filter(a => a === 'limit:membres_parcours')).toEqual([]);
    expect(r.moi).toBe(4242);
  });
});

/* ------------------------------------------------------------------ */
test.describe('Retours', () => {
  test('le formulaire joint le contexte et les erreurs techniques', async ({ page }) => {
    const erreurs = await ouvrir(page);
    await poser(page, { atelier: ATELIER_SEMAINE_PASSEE.map(v => v === '@@SAMEDI@@' ? jours().samedi : v), dm: jours().dm });
    const r = await page.evaluate(() => {
      noterErr('TypeError: quelque chose a cassé');
      curTab = 'mm';
      const c = retContexte();
      retOuvrir('bug');
      const vu = document.getElementById('retCard').textContent;
      return { ctx: c, formulaire: vu.includes('Bug') && vu.includes('Ce qui sera joint') };
    });
    expect(r.ctx.onglet).toBe('Mail Manager');
    expect(r.ctx.nav).toBeTruthy();
    expect(r.ctx.ecran).toMatch(/^\d+×\d+$/);
    expect(r.ctx.erreurs.length).toBe(1);
    expect(r.formulaire).toBe(true);
    expect(erreurs).toEqual([]);
  });

  test('la liste se rend, avec ses filtres et le tri par voix', async ({ page }) => {
    const erreurs = await ouvrir(page);
    await poser(page, { atelier: ATELIER_SEMAINE_PASSEE.map(v => v === '@@SAMEDI@@' ? jours().samedi : v), dm: jours().dm });
    const r = await page.evaluate(() => {
      EST_ADMIN = true;
      RET = [{ id: 1, membre_id: 20028, auteur: 'Moi Test', type: 'bug', titre: 'Un souci',
               texte: 'Détail', contexte: { onglet: 'Accueil', erreurs: [] }, statut: 'nouveau',
               reponse: '', cree_le: new Date().toISOString(), votes: 2, jai_vote: false, a_moi: true }];
      showTab('fb'); buildRetours();
      const t = document.getElementById('retListe').textContent;
      return { titre: t.includes('Un souci'), auteur: t.includes('Moi Test'),
               statut: t.includes('À traiter'),
               filtres: [...document.querySelectorAll('[data-retf]')].map(x => x.textContent),
               admin: !!document.querySelector('[data-retstatut="1"]') };
    });
    expect(r.titre && r.auteur && r.statut).toBe(true);
    expect(r.filtres[0]).toContain('Tout');
    expect(r.admin, 'un admin doit pouvoir changer le statut').toBe(true);
    expect(erreurs).toEqual([]);
  });
});

/* ------------------------------------------------------------------ */
test.describe('Audit de confidentialité', () => {
  // Non-régression du 14/09/2026 : l'Action de mise à jour a échoué parce que le Mail Manager
  // écrivait le nom du réseau dans la page. Le nom est désormais assumé (liste blanche partagée
  // entre update.py et garde.py) — mais « asso » et les noms de la lignée restent interdits.
  const { spawnSync } = require('child_process');
  const os = require('os');
  const GARDE = path.join(RACINE, 'tests', 'garde.py');
  // « Jeanne » et non « Jean » (02/11/2026) : l’audit compare des sous-chaînes et le simulateur Jeanbrun contient « jean ».
  const ENV = { API_BASE: 'https://api.asso-forman.fr', LIGNEE: 'Jeanne Dupont,Marie Martin' };

  const lancer = (fichier) => spawnSync('python3', [GARDE, fichier],
    { encoding: 'utf8', env: { ...process.env, ...ENV } });
  const fabriquer = (nom, transforme) => {
    const f = path.join(os.tmpdir(), nom);
    fs.writeFileSync(f, transforme(lire('index.html')), 'utf8');
    return f;
  };

  test('le nom du réseau et « asso » sont autorisés, la lignée ne l’est pas', () => {
    const vrai = lancer(path.join(RACINE, 'index.html'));
    test.skip(vrai.error && vrai.error.code === 'ENOENT', 'python3 absent');
    expect(vrai.status, 'la page réelle doit passer le garde-fou :\n' + vrai.stdout).toBe(0);

    expect(lancer(fabriquer('kairos-lignee.html', s => s.replace('<title>', '<title>Dupont '))).status,
      'un nom de la lignée doit être refusé').toBe(1);
    expect(lancer(fabriquer('kairos-asso.html', s => s.replace('<title>', '<title>notre association '))).status,
      '« asso » / « association » sont autorisés depuis le 04/11/2026').toBe(0);
    expect(lancer(fabriquer('kairos-mail.html', s => s.replace('<title>', '<title>contact@exemple.fr '))).status,
      'une adresse e-mail doit être refusée').toBe(1);
  });
});

/* ------------------------------------------------------------------ */
test.describe('Parcours « Où en es-tu ? »', () => {
  // Règle du 14/09/2026 : la phase ouverte est la première non terminée, et dedans la plus
  // ancienne étape incomplète. Quand tout est validé, tout reste replié.
  const CONTENU_TEST = {
    pages: {},
    parcours: [
      { n: 1, t: 'Fondations', etapes: [
        { t: 'Étape A', check: ['a1', 'a2'] },
        { t: 'Étape B', check: ['b1'] },
        { t: 'Étape C', check: ['c1'] } ] },
      { n: 2, t: 'Lancement', etapes: [ { t: 'Étape D', check: ['d1'] } ] },
    ],
  };

  const rendre = (page, check) => page.evaluate(({ contenu, check }) => {
    document.getElementById('lock').style.display = 'none';
    document.getElementById('app').style.display = 'grid';
    document.getElementById('homeParcoursPanel').hidden = false;
    CONTENU = contenu; CHECK = check; PARCOURS = null;
    curPhase = 0; phaseChoisie = false;
    buildPhases();
    const details = [...document.querySelectorAll('#homeEtapes details')];
    return {
      phase: (document.querySelector('#homePhases .phase.on') || {}).textContent || '',
      ouvertes: details.map((d, i) => d.open ? details[i].querySelector('summary').textContent : null).filter(Boolean),
      nbEtapes: details.length,
    };
  }, { contenu: CONTENU_TEST, check });

  test('rien de coché : la première étape de la première phase', async ({ page }) => {
    await ouvrir(page);
    const r = await rendre(page, {});
    expect(r.phase).toContain('Fondations');
    expect(r.ouvertes.length).toBe(1);
    expect(r.ouvertes[0]).toContain('Étape A');
  });

  test('une étape terminée : on ouvre la suivante, pas la première', async ({ page }) => {
    await ouvrir(page);
    const r = await rendre(page, { '0-0-0': true, '0-0-1': true });
    expect(r.ouvertes[0]).toContain('Étape B');
  });

  test('un trou au milieu : on ouvre la plus ancienne incomplète', async ({ page }) => {
    await ouvrir(page);
    // A et C finies, B non : c'est B qui s'ouvre
    const r = await rendre(page, { '0-0-0': true, '0-0-1': true, '0-2-0': true });
    expect(r.ouvertes[0]).toContain('Étape B');
  });

  test('phase 1 terminée : on passe à la phase 2', async ({ page }) => {
    await ouvrir(page);
    const r = await rendre(page, { '0-0-0': true, '0-0-1': true, '0-1-0': true, '0-2-0': true });
    expect(r.phase).toContain('Lancement');
    expect(r.ouvertes[0]).toContain('Étape D');
  });

  test('tout est validé : tout est replié', async ({ page }) => {
    await ouvrir(page);
    const r = await rendre(page, { '0-0-0': true, '0-0-1': true, '0-1-0': true, '0-2-0': true, '1-0-0': true });
    expect(r.nbEtapes).toBeGreaterThan(0);
    expect(r.ouvertes, 'plus rien ne doit être ouvert quand tout est fait').toEqual([]);
  });
});

/* ------------------------------------------------------------------ */
test.describe('Liens partagés', () => {
  // Régression du 14/09/2026 : https://mykairos.fr/#mail-manager ouvrait l'accueil. L'onglet
  // n'apparaît qu'une fois les données chargées, et routeHash() abandonne quand le bouton est
  // encore masqué — sans que personne ne repasse ensuite.
  const arriverAvec = (page, hash) => page.evaluate((h) => {
    document.getElementById('lock').style.display = 'none';
    document.getElementById('app').style.display = 'grid';
    location.hash = h;
    HASH_INITIAL = h; HASH_APPLIQUE = false;
    window.__booted = true;
    // état du tout début : l'onglet visé n'est pas encore révélé
    document.querySelectorAll('[data-v="mm"],[data-v="fb"]').forEach(x => x.hidden = true);
    routeHash();
    const avant = (document.querySelector('section.view.on') || {}).id;
    // …puis les données arrivent et l'onglet apparaît
    document.querySelectorAll('[data-v="mm"],[data-v="fb"]').forEach(x => x.hidden = false);
    routerQuandPret();
    return { avant, apres: (document.querySelector('section.view.on') || {}).id };
  }, hash);

  test('#mail-manager ouvre le Mail Manager, pas l’accueil', async ({ page }) => {
    await ouvrir(page);
    const r = await arriverAvec(page, '#mail-manager');
    expect(r.avant, 'au tout début l’onglet n’est pas encore là').toBe('v-home');
    expect(r.apres, 'une fois les données chargées, le lien doit aboutir').toBe('v-mm');
  });

  test('un lien avec des paramètres emmène jusqu’à la bonne sous-vue', async ({ page }) => {
    await ouvrir(page);
    const r = await page.evaluate(() => {
      document.getElementById('lock').style.display = 'none';
      document.getElementById('app').style.display = 'grid';
      MOI_ID = 20028; MM_SEM = mmSemCour();
      MM = { semaine: MM_SEM, donnees: {}, statut: 'brouillon', maj: null };
      MM_REG = { participe: true, reglages: {} }; MM_OBJ = {}; MM_MUR = []; MM_LIGNES = [];
      PARCOURS = { statut: 'ROLE_BEMAN', etapes: {} };
      byId.set(20028, { id: 20028, name: 'Moi', parrain: 'P', mgr: 'M', date: '2025-07-01' });
      location.hash = '#mail-manager?s=le-mur';
      HASH_INITIAL = location.hash; HASH_APPLIQUE = false;
      window.__booted = true;
      document.querySelectorAll('[data-v="mm"]').forEach(x => x.hidden = true);
      routeHash();
      document.querySelectorAll('[data-v="mm"]').forEach(x => x.hidden = false);
      routerQuandPret();
      return { vue: (document.querySelector('section.view.on') || {}).id, sousVue: MM_SUB };
    });
    expect(r.vue).toBe('v-mm');
    expect(r.sousVue).toBe('mur');
  });

  test('si la personne a navigué entre-temps, on ne la déplace pas', async ({ page }) => {
    await ouvrir(page);
    const r = await page.evaluate(() => {
      document.getElementById('lock').style.display = 'none';
      document.getElementById('app').style.display = 'grid';
      location.hash = '#mail-manager';
      HASH_INITIAL = '#mail-manager'; HASH_APPLIQUE = false;
      window.__booted = true;
      document.querySelectorAll('[data-v="mm"]').forEach(x => x.hidden = true);
      // elle est partie sur les ateliers pendant le chargement
      showTab('cat'); curTab = 'cat'; location.hash = '#ateliers';
      document.querySelectorAll('[data-v="mm"]').forEach(x => x.hidden = false);
      routerQuandPret();
      return (document.querySelector('section.view.on') || {}).id;
    });
    expect(r, 'le lien ne doit pas reprendre la main après une navigation').toBe('v-cat');
  });
});

/* ------------------------------------------------------------------ */
test.describe('Admin → Journal', () => {
  // Règle du 14/09/2026 : une tâche qui n'a jamais tourné n'est pas une anomalie — elle vient
  // d'être déclarée, ou elle ne se lance qu'à la demande. Seule une tâche qui tournait et s'est
  // tue est « en retard ».
  const rendre = (page, taches) => page.evaluate(async (taches) => {
    document.getElementById('lock').style.display = 'none';
    document.getElementById('app').style.display = 'grid';
    SB = { rpc: async () => ({ data: taches }),
           from: () => ({ select: () => ({ order: () => ({ limit: async () => ({ data: [] }) }) }) }) };
    SBUSER = { id: 'u', email: 'x' };
    await buildJournal();
    const badge = document.getElementById('jrnBadge');
    return {
      note: document.getElementById('jrnNote').textContent,
      badge: badge && !badge.hidden ? badge.textContent : '',
      retards: document.querySelectorAll('#jrnEtat .jrn-ret').length,
      lignes: document.querySelectorAll('#jrnEtat tr').length,
      pastilles: [...document.querySelectorAll('#jrnEtat .jrn-p')].map(x => x.textContent),
    };
  }, taches);

  // Jeu d'essai volontairement pessimiste : « en_retard: true » sur une tâche jamais vue, ce que
  // renvoyait le serveur avant le correctif. Le portail doit tenir même si la base le lui redit.
  const tache = (o) => Object.assign({
    cle: 't', libelle: 'Une tâche', source: 'github', cadence_h: 24, derniere_le: null,
    dernier_statut: null, dernier_resume: null, derniere_erreur: null, duree_s: null,
    heures_depuis: null, en_retard: true, echecs_7j: 0, passages_7j: 0 }, o);

  test('une tâche jamais exécutée n’est pas une alerte', async ({ page }) => {
    await ouvrir(page);
    const r = await rendre(page, [tache({ cle: 'tests', libelle: 'Tests du portail' })]);
    expect(r.pastilles[0]).toBe('Jamais exécutée');
    expect(r.retards, 'pas d’étiquette « en retard » sur une tâche jamais vue').toBe(0);
    expect(r.badge, 'pas de pastille rouge').toBe('');
    expect(r.note).toContain('n’ont pas encore tourné');
  });

  test('une tâche qui s’est tue reste une alerte', async ({ page }) => {
    await ouvrir(page);
    const vieux = new Date(Date.now() - 4 * 86400e3).toISOString();
    const r = await rendre(page, [tache({ cle: 'update', libelle: 'Mise à jour',
      derniere_le: vieux, dernier_statut: 'succes', en_retard: true })]);
    expect(r.retards).toBe(1);
    expect(r.note).toContain('demande ton attention');
  });

  test('un échec reste une alerte', async ({ page }) => {
    await ouvrir(page);
    const r = await rendre(page, [tache({ cle: 'update', libelle: 'Mise à jour',
      derniere_le: new Date().toISOString(), dernier_statut: 'echec',
      derniere_erreur: 'quelque chose a cassé', en_retard: false })]);
    expect(r.note).toContain('demande ton attention');
  });

  test('le mélange : une jamais vue et une en échec → une seule alerte', async ({ page }) => {
    await ouvrir(page);
    const r = await rendre(page, [
      tache({ cle: 'tests', libelle: 'Tests du portail' }),
      tache({ cle: 'update', libelle: 'Mise à jour', derniere_le: new Date().toISOString(),
              dernier_statut: 'echec', derniere_erreur: 'boum', en_retard: false }),
    ]);
    expect(r.note).toBe('1 tâche demande ton attention.');
    expect(r.badge).toBe('1');
  });
});

/* ------------------------------------------------------------------ */
/* Téléphone : la mise en page doit tenir dans 390 px de large.
   Régression du 14/09/2026 — sur « Parcours découverte », la règle #pdList .ev (un identifiant,
   donc plus spécifique que .ev) l'emportait sur la bascule mobile : la carte restait sur trois
   colonnes et le titre comme l'adresse tombaient à un mot par ligne. */
test.describe('Téléphone (390 px)', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  // Le balisage exact produit par buildPd() : catégorie, horaire, puis le corps.
  const CARTE = `<div class="day"><div class="day-h"><span class="d">Mercredi 16 septembre 2026</span></div>
    <div class="ev"><div><span class="chip" style="background:#9B8CFF">Découverte Métier</span></div>
    <div><div class="hor num">09:00 - 12:00</div></div>
    <div class="body"><a class="t" href="#">Découverte métier matinée</a>
    <div class="meta">Paris 9e — 12 rue de la Chaussée d'Antin · <span class="pilotes">Aymeric d'Astorg</span></div>
    <div class="xtras"><span class="xtra pub">Ouvert à tous</span><span class="xtra places">41/60</span>
    <span class="xtra lig-in">Lignée inscrite : <b class="lig-open">Moi Test</b></span>
    <a class="xtra act" href="#">Rejoindre la visio ↗</a></div></div></div></div>`;

  test('la carte de session passe sur une colonne et rien ne déborde', async ({ page }) => {
    await ouvrir(page);
    const m = await page.evaluate((html) => {
      document.getElementById('lock').style.display = 'none';
      document.getElementById('app').style.display = 'grid';
      document.querySelectorAll('section.view').forEach(v => v.classList.remove('on'));
      document.getElementById('v-pd').classList.add('on');
      document.getElementById('pdList').innerHTML = html;
      const L = document.documentElement.clientWidth, r = el => el.getBoundingClientRect();
      return {
        ecran: L,
        corps: Math.round(r(document.querySelector('#pdList .ev .body')).width),
        titre: Math.round(r(document.querySelector('#pdList .ev .body a.t')).height),
        debordePage: document.documentElement.scrollWidth > L,
        debordeCarte: [...document.querySelectorAll('#pdList .ev *')]
          .some(e => r(e).right > L + 1 || r(e).left < -1),
      };
    }, CARTE);

    expect(m.ecran).toBe(390);
    // Avant le correctif le corps ne recevait qu'un reliquat de colonne : il tenait sur ~30 px.
    expect(m.corps, 'le corps de la carte doit occuper toute la largeur').toBeGreaterThan(260);
    // Le titre tenait sur trois lignes dans une colonne étroite ; il en fait une ici.
    expect(m.titre, 'le titre ne doit pas s’empiler sur plusieurs lignes').toBeLessThan(30);
    expect(m.debordePage, 'la page ne défile pas latéralement').toBe(false);
    expect(m.debordeCarte, 'aucun élément de la carte ne sort de l’écran').toBe(false);
  });

  test('les filtres occupent toute la largeur et les jours tiennent sur une ligne', async ({ page }) => {
    await ouvrir(page);
    const m = await page.evaluate(() => {
      document.getElementById('lock').style.display = 'none';
      document.getElementById('app').style.display = 'grid';
      document.querySelectorAll('section.view').forEach(v => v.classList.remove('on'));
      document.getElementById('v-pd').classList.add('on');
      const r = el => el.getBoundingClientRect();
      setupDays('pdDays', () => {});                 // les sept boutons sont posés par le portail
      const j = [...document.querySelectorAll('#v-pd .daybtns button')];
      return {
        cat: Math.round(r(document.getElementById('pdCat')).width),
        lieu: Math.round(r(document.getElementById('pdLieu')).width),
        jours: j.length,
        lignesDeJours: new Set(j.map(b => Math.round(r(b).top))).size,
      };
    });
    expect(m.cat, 'les deux listes déroulantes ont la même largeur').toBe(m.lieu);
    expect(m.cat, 'elles prennent toute la largeur disponible').toBeGreaterThan(300);
    expect(m.jours).toBe(7);
    expect(m.lignesDeJours, 'les sept jours restent sur une seule ligne').toBe(1);
  });

  test('le tableau des souscriptions ne défile pas latéralement', async ({ page }) => {
    await ouvrir(page);
    const m = await page.evaluate(() => {
      document.getElementById('lock').style.display = 'none';
      document.getElementById('app').style.display = 'grid';
      document.querySelectorAll('section.view').forEach(v => v.classList.remove('on'));
      const v = document.getElementById('v-mm'); v.classList.add('on'); v.hidden = false;
      MM_PRODUITS = ['Assurance Vie', 'PER', 'SCPI', 'Girardin'];
      const d = { sous: [{ t: 'Assurance Vie', vi: 15000, vp: 250 }, { t: 'PER', vi: 5000, vp: 100 }] };
      document.getElementById('mmMoi').innerHTML = '<div class="panel">' + mmSous(d, false) + '</div>';
      const w = document.querySelector('#mmMoi .mm-wrap');
      const lbl = [...document.querySelectorAll('#mmMoi .mm-tbl td[data-l]')].map(t => t.dataset.l);
      return { deborde: w.scrollWidth > w.clientWidth + 1, libelles: lbl.slice(0, 3),
               entete: getComputedStyle(document.querySelector('#mmMoi .mm-tbl thead')).position };
    });
    expect(m.deborde, 'chaque ligne est empilée : plus de défilement latéral').toBe(false);
    expect(m.libelles).toEqual(['Produit', 'Versement initial', 'Versement programmé']);
    expect(m.entete, 'l’entête du tableau est masqué au profit des libellés de ligne').toBe('absolute');
  });
});

/* ------------------------------------------------------------------ */
/* Nouveautés — ce qui vient d'être ajouté ou modifié.
   La date d'ajout n'existe pas dans l'API FORMAN : elle est déduite par update.py en comparant
   chaque passage au précédent (voir tests/nouveautes.py pour cette partie). Ici on vérifie ce que
   le portail en fait : la fenêtre de 14 jours, le repère personnel, le filtre et le bandeau. */
test.describe('Nouveautés', () => {
  const ilYA = j => new Date(Date.now() - j * 86400e3).toISOString().slice(0, 19) + 'Z';
  const dans = j => {
    const d = new Date(Date.now() + j * 86400e3);
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  };

  // Pose quatre ateliers aux états connus, puis renvoie ce que le portail en dit.
  async function poserNouv(page, vuLe) {
    return page.evaluate(({ recent, vieux, hier, passe, vu }) => {
      document.getElementById('lock').style.display = 'none';
      document.getElementById('app').style.display = 'grid';
      const at = (id, titre, start) => ({ id, th: 'PARCOURS DECOUVERTE', thRaw: 'PARCOURS DECOUVERTE',
        title: titre, start, end: start, lieu: 'Visio', pilotes: 'Diane P.', hor: '09:00 - 12:00',
        siteId: null, max: 20, total: 5, guests: [], wait: [], link: '', pw: '', pub: '', hab: '',
        k: 'a', url: '#', tkey: titre });
      A.length = 0;
      A.push(at(1, 'Ajouté hier', dans(10)), at(2, 'Ajouté il y a 30 jours', dans(12)),
             at(3, 'Déplacé hier', dans(14)), at(4, 'Ajouté hier mais déjà passé', passe));
      NOUV = { 'a:1': hier, 'a:2': vieux, 'a:4': hier };
      MODIF = { 'a:3': [hier, ['d', 'p']] };
      VU_LE = vu;
      const et = id => { const e = neufEtat(A.find(a => a.id === id)); return e && { q: e.q, lib: e.lib, nonVu: neufNonVu(e) }; };
      return { a1: et(1), a2: et(2), a3: et(3), a4: et(4), total: neufTout().length };
    }, { hier: ilYA(1), vieux: ilYA(30), passe: dans(-3), vu: vuLe });
  }
  // `dans` doit exister dans la page : on le réinjecte avec les valeurs déjà calculées côté test.
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(({ d10, d12, d14, dm3 }) => {
      window.dans = j => ({ 10: d10, 12: d12, 14: d14, '-3': dm3 })[j];
    }, { d10: dans(10), d12: dans(12), d14: dans(14), dm3: dans(-3) });
  });

  test('la fenêtre de 14 jours, les modifications et les séances passées', async ({ page }) => {
    await ouvrir(page);
    const r = await poserNouv(page, '');
    expect(r.a1, 'ajouté hier → Nouveau').toMatchObject({ q: 'n', lib: 'Nouveau' });
    expect(r.a2, 'ajouté il y a 30 jours → plus rien').toBeNull();
    expect(r.a3, 'déplacé hier → la nature du changement est nommée').toMatchObject({ q: 'm' });
    expect(r.a4, 'une séance déjà passée n’est jamais une nouveauté').toBeNull();
    expect(r.total).toBe(2);
  });

  test('sans repère, tout ce qui est dans la fenêtre est « non vu »', async ({ page }) => {
    await ouvrir(page);
    const r = await poserNouv(page, '');
    expect(r.a1.nonVu).toBe(true);
    expect(r.a3.nonVu).toBe(true);
  });

  test('le repère « depuis ta dernière visite » éteint ce qui a déjà été vu', async ({ page }) => {
    await ouvrir(page);
    const r = await poserNouv(page, new Date().toISOString());   // visité à l’instant
    expect(r.a1, 'la pastille reste dans la liste…').toMatchObject({ lib: 'Nouveau' });
    expect(r.a1.nonVu, '…mais elle n’est plus « fraîche »').toBe(false);
    expect(r.a3.nonVu).toBe(false);
  });

  test('Admin → Nouveautés trie par date d’ajout et pose un point sur les onglets', async ({ page }) => {
    await ouvrir(page);
    await poserNouv(page, '');
    const r = await page.evaluate(() => {
      R.length = 0; F.length = 0; E.length = 0;
      buildNouv(); nvPoints();
      const el = document.getElementById('admNouv');
      return {
        visible: !el.hidden,
        titre: el.querySelector('.nv-h h2').textContent,
        ordre: [...el.querySelectorAll('.nv-it b')].map(b => b.textContent),
        pastilles: [...el.querySelectorAll('.nv-it .xtra.neuf')].map(x => x.textContent),
        points: [...document.querySelectorAll('nav.tabs.side [data-v] .nv-pt')].map(d => d.closest('[data-v]').dataset.v),
      };
    });
    expect(r.visible).toBe(true);
    expect(r.titre).toContain('2 nouveautés');
    // les deux portent le même horodatage : l’ordre importe peu, mais les deux doivent être là
    expect(r.ordre.sort()).toEqual(['Ajouté hier', 'Déplacé hier']);
    expect(r.pastilles).toContain('Nouveau');
    expect(r.points, 'le point se pose sur l’onglet du parcours découverte').toContain('pd');
  });

  test('chaque nouveauté annonce le jour de la semaine et le ou les pilotes', async ({ page }) => {
    await ouvrir(page);
    await poserNouv(page, '');
    const r = await page.evaluate(() => {
      R.length = 0; F.length = 0; E.length = 0;
      buildNouv();
      const dates = [...document.querySelectorAll('#admNouv .nv-d')].map(x => x.textContent);
      const it = neufTout()[0].a;
      it.pilotes = 'Diane P., Aymeric A.'; buildNouv();
      const deux = document.querySelector('#admNouv .nv-d').textContent;
      it.pilotes = 'Diane P.'; buildNouv();
      const un = document.querySelector('#admNouv .nv-d').textContent;
      it.pilotes = ''; buildNouv();
      const aucun = document.querySelector('#admNouv .nv-d').textContent;
      return { dates, deux, un, aucun, jeudi: fmtDJour('2026-09-24'), dimanche: fmtDJour('2026-09-20') };
    });
    expect(r.jeudi).toBe('jeudi 24/09/2026');
    expect(r.dimanche).toBe('dimanche 20/09/2026');
    expect(r.dates.length).toBeGreaterThan(0);
    expect(r.deux).toContain('Pilotes : Diane P., Aymeric A.');
    expect(r.un).toContain('Pilote : Diane P.');
    expect(r.aucun).not.toContain('Pilote');
    r.dates.forEach(d => expect(d).toMatch(/^(lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche) \d{2}\/\d{2}\/\d{4}/));
  });

  test('le filtre « Nouveautés » ne garde que ce qui est récent', async ({ page }) => {
    await ouvrir(page);
    await poserNouv(page, '');
    const r = await page.evaluate(() => {
      buildPd();
      const avant = document.getElementById('pdCount').textContent;
      const c = document.getElementById('pdNeuf');
      c.checked = true; c.dispatchEvent(new Event('change'));
      const apres = document.getElementById('pdCount').textContent;
      const titres = [...document.querySelectorAll('#pdList .ev .body a.t')].map(a => a.textContent);
      return { avant, apres, titres };
    });
    expect(r.avant, 'les trois sessions à venir sont listées').toContain('3');
    expect(r.apres, 'seules les deux nouveautés restent').toContain('2');
    expect(r.titres.sort()).toEqual(['Ajouté hier', 'Déplacé hier']);
  });
});

/* ------------------------------------------------------------------ */
test.describe('Mail Manager — production et texte libre', () => {
  // Rend le formulaire, la fiche de lecture et l'export texte à partir des mêmes données.
  async function rendre(page, donnees, prive) {
    return page.evaluate(({ d, prive }) => {
      document.getElementById('lock').style.display = 'none';
      document.getElementById('app').style.display = 'grid';
      document.querySelectorAll('[data-v="mm"]').forEach(x => x.hidden = false);
      MM_PRODUITS = ['Assurance Vie', 'PER'];
      MM_OBJ = { va_dec: 120000, eva_pmr: 500000 };
      const sem = mmSemCour();
      const copie = () => JSON.parse(JSON.stringify(d));
      document.getElementById('mmMoi').innerHTML = mmCorps(copie(), '', false, sem);
      document.getElementById('mmMur').innerHTML = mmFiche(copie(), prive, sem, MM_OBJ);
      const lire = sel => [...document.querySelectorAll(sel)];
      // l'intitulé peut porter une précision à côté (« Production 2026-2027 »)
      const ligne = k => {
        const l = lire('#mmMur .mm-f .l').find(x => x.querySelector('.k').textContent.startsWith(k));
        return l ? l.querySelector('.v') : null;
      };
      return {
        groupes: lire('#mmMoi .mm-lab').map(l => l.textContent).filter(t => /^(Personnel|Équipe)/.test(t)),
        champs: lire('#mmMoi .mm-cpt .mm-c > label').map(l => l.textContent).slice(-6),
        production: (ligne('Production') || {}).innerText || '',
        rangs: ligne('Production')
          ? [...ligne('Production').querySelectorAll('.kpi')].map(k => k.textContent.replace(/[\s\u00a0\u202f]+/g, ' ').trim())
          : [],
        faits: (ligne('Faits marquants') || {}).innerText || '',
        blancFaits: ligne('Faits marquants')
          ? getComputedStyle(ligne('Faits marquants').querySelector('p')).whiteSpace : '',
        blancFocus: ligne('Focus') ? getComputedStyle(ligne('Focus').querySelector('p')).whiteSpace : '',
        blancMot: ligne('Mot à la lignée')
          ? getComputedStyle(ligne('Mot à la lignée').querySelector('p')).whiteSpace : '',
        migre: mmMigre(copie()).prod,
        texte: mmTexte(copie(), 'Moi Test', sem).split('\n').filter(l => /VA \+|VP annualisés|Nombre de clients/.test(l)),
        exportComplet: mmTexte(copie(), 'Moi Test', sem),
      };
    }, { d: donnees, prive });
  }

  const DONNEES = {
    pf: 'Julie : NC AV\nAlice : SCPI enfin validée',
    cf: 'Mardi : golf\nVendredi : signer',
    prod: { va: 30000, vaa: 5000, vaec: 12000, vp: 150, clients: 14, eva: 80000, evaec: 20000 },
    p: { r0: 3 }, c: { r0: 1 }, av: {}, sous: [], auto: {},
  };

  test('la section Production demande le personnel puis l’équipe sur 4 niveaux', async ({ page }) => {
    await ouvrir(page);
    const r = await rendre(page, DONNEES, '');
    expect(r.groupes[0]).toMatch(/^Personnel/);
    expect(r.groupes[1]).toMatch(/^Équipe/);
    expect(r.groupes[1], 'les quatre niveaux sont précisés').toContain('4 niveaux');
    expect(r.champs).toEqual([
      'VA + VAA VC', 'VA + VAA EC', 'VP annualisés', 'Nombre de clients',   // personnel
      'VA + VAA VC', 'VA + VAA EC',                                          // équipe
    ]);
  });

  test('personnel et équipe restent distincts sur le mur et dans l’export', async ({ page }) => {
    await ouvrir(page);
    const r = await rendre(page, DONNEES, '');
    // Les libellés courts sont identiques des deux côtés. Sur le mur c'est le rang qui les sépare
    // (une ligne « Personnel », une ligne « Équipe ») ; dans l'export, où tout est à plat, ce sont
    // les libellés longs qui portent la distinction.
    expect(r.rangs, 'deux rangs : personnel puis équipe').toHaveLength(2);
    expect(r.rangs[0]).toMatch(/^Personnel/);
    expect(r.rangs[0]).toContain('VA + VAA VC35 000 €');
    expect(r.rangs[0]).toContain('Nombre de clients14');
    expect(r.rangs[1]).toMatch(/^Équipe/);
    expect(r.rangs[1]).toContain('VA + VAA VC80 000 €');
    expect(r.rangs[1], 'les clients ne sont pas un chiffre d’équipe').not.toContain('Nombre de clients');
    for (const attendu of ['VA + VAA VC personnel', 'VA + VAA EC personnel',
                           'VA + VAA VC équipe', 'VA + VAA EC équipe']) {
      expect(r.texte.join('\n'), attendu + ' (export texte)').toContain(attendu);
    }
  });

  test('l’ancien compteur VAA est replié dans « VA + VAA VC » (reprise du 14/09/2026)', async ({ page }) => {
    await ouvrir(page);
    const r = await rendre(page, DONNEES, '');
    expect(r.migre.va, '30 000 de VA + 5 000 de VAA').toBe(35000);
    expect(r.migre.vaa, 'l’ancienne clé disparaît').toBeUndefined();
    // les montants portent des espaces insécables : on normalise avant de comparer
    expect(r.production.replace(/[\s\u00a0\u202f]+/g, ' ')).toContain('35 000 €');
  });

  test('l’export texte annonce les champs libres avant leur contenu', async ({ page }) => {
    await ouvrir(page);
    const r = await rendre(page, DONNEES, '');
    // Sans intitulé, le lecteur du mail tombait sur deux lignes de texte sorties de nulle part.
    expect(r.exportComplet).toContain('Faits marquants :\nJulie : NC AV\nAlice : SCPI enfin validée');
    expect(r.exportComplet).toContain('Mon focus de la semaine :\nMardi : golf\nVendredi : signer');
  });

  test('un champ libre vide n’ajoute pas d’intitulé orphelin', async ({ page }) => {
    await ouvrir(page);
    const r = await rendre(page, Object.assign({}, DONNEES, { pf: '', cf: '   \n ' }), '');
    expect(r.exportComplet).not.toContain('Faits marquants');
    expect(r.exportComplet).not.toContain('Mon focus de la semaine');
  });

  test('les jauges de production suivent la frappe, sans perdre le curseur', async ({ page }) => {
    await ouvrir(page);
    // Elles étaient dessinées une fois pour toutes à l'ouverture : on pouvait saisir 84 690 € et
    // lire « 0 € / 300 000 € · 0 % » juste en dessous.
    await page.evaluate(() => {
      document.getElementById('lock').style.display = 'none';
      document.getElementById('app').style.display = 'grid';
      document.querySelectorAll('[data-v="mm"]').forEach(x => x.hidden = false);
      document.getElementById('v-mm').classList.add('on');
      document.getElementById('sm-moi').classList.add('on');
      MM_PRODUITS = []; MM_SEM = mmSemCour();
      MM_OBJ = { va_dec: 300000, eva_dec: 50000, clients_dec: 20 };
      MM = { statut: 'brouillon', maj: null, donnees: { prod: {}, p: {}, c: {}, av: {}, sous: [], auto: {} } };
      document.getElementById('mmMoi').innerHTML = mmCorps(MM.donnees, '', false, MM_SEM);
      document.querySelectorAll('#mmMoi details').forEach(x => x.open = true);
    });
    const net = t => t.replace(/[\s\u00a0\u202f]+/g, ' ').trim();
    const jauges = () => page.evaluate(() =>
      [...document.querySelectorAll('#mmProdJ .mm-j .t')].map(t => t.textContent))
      .then(l => l.map(net));

    expect((await jauges())[0]).toContain('0 € / 300 000 €');
    await page.fill('#v-mm input[data-mm="prod.va"]', '16800');
    await page.fill('#v-mm input[data-mm="prod.vaec"]', '67890');
    await page.fill('#v-mm input[data-mm="prod.clients"]', '11');
    const apres = await jauges();
    expect(apres[0], 'le validé compagnie et l’en cours se cumulent').toContain('84 690 € / 300 000 € · 28 %');
    expect(apres.join(' | ')).toContain('11 / 20 · 55 %');
    // Les jauges vivent dans leur propre conteneur : redessiner ne doit pas voler le curseur.
    expect(await page.evaluate(() => document.activeElement.dataset.mm)).toBe('prod.clients');
    // Le rythme requis suit lui aussi
    const notes = (await page.evaluate(() =>
      [...document.querySelectorAll('#mmProdJ .mm-note')].map(n => n.textContent))).map(net);
    expect(notes[0], 'le rythme requis est recalculé').toContain('rythme requis');
    expect(notes[0]).not.toContain('18 750');       // le rythme d'avant la saisie
  });

  test('la production nomme le PMR en cours et liste les PMR passés depuis 2022', async ({ page }) => {
    await ouvrir(page);
    const r = await page.evaluate(() => {
      document.getElementById('lock').style.display = 'none';
      document.getElementById('app').style.display = 'grid';
      document.querySelectorAll('[data-v="mm"]').forEach(x => x.hidden = false);
      MM_PRODUITS = []; MM_OBJ = {}; MM_SEM = mmSemCour();
      const d = { prod: { va: 16800, pmr: { 2025: { va: 180000, eva: 420000 }, 2024: { va: 95000 } } },
                  p: {}, c: {}, av: {}, sous: [], auto: {} };
      MM = { statut: 'brouillon', maj: null, donnees: JSON.parse(JSON.stringify(d)) };
      document.getElementById('mmMoi').innerHTML = mmCorps(MM.donnees, '', false, MM_SEM);
      const net = t => t.replace(/[\s\u00a0\u202f]+/g, ' ').trim();
      // l'exercice se déduit de la date du jour : aucune année n'est figée dans le test
      const an = +new Date().getMonth() >= 7 ? new Date().getFullYear() : new Date().getFullYear() - 1;
      return {
        an,
        titres: [...document.querySelectorAll('#mmMoi .mm-lab')].map(l => net(l.textContent))
                  .filter(t => /PMR/.test(t)).join(' | '),
        exercices: [...document.querySelectorAll('#mmMoi .mm-pmr tbody tr:not(.tot) td:first-child')].map(t => t.textContent),
        champs: [...document.querySelectorAll('#mmMoi .mm-pmr input')].map(i => i.dataset.mm),
        cumul: [document.getElementById('mmPmrTP').textContent, document.getElementById('mmPmrTE').textContent].map(net),
        resume: net(document.querySelector('#mmMoi .mm-pmr-d summary').textContent),
        note: net(document.querySelector('#mmMoi .mm-pmr-d .mm-note').textContent),
        fiche: net(mmFiche(JSON.parse(JSON.stringify(d)), '', MM_SEM, {})),
        texte: mmTexte(JSON.parse(JSON.stringify(d)), 'Moi', MM_SEM),
      };
    });
    const cour = r.an + '-' + (r.an + 1);
    expect(r.titres, 'le bloc personnel annonce le PMR en cours').toContain('Personnel — PMR en cours (' + cour + ')');
    expect(r.titres, 'l’équipe aussi').toContain('sur 4 niveaux, PMR en cours (' + cour + ')');
    // Le bloc des PMR passés est replié derrière son résumé (voir « saisie et vocabulaire ») :
    // c'est là qu'on lit son intitulé, et la valeur attendue est rappelée juste en dessous.
    expect(r.resume, 'le résumé nomme le bloc').toContain('PMR passés');
    expect(r.note, 'et dit quelle valeur on attend').toContain('VA + VAA VC');
    // du plus récent à 2022-2023, sans l'exercice en cours
    const attendus = [];
    for (let y = r.an - 1; y >= 2022; y--) attendus.push(y + '-' + (y + 1));
    expect(r.exercices).toEqual(attendus);
    expect(r.exercices).not.toContain(cour);
    expect(r.champs.slice(0, 2)).toEqual(['prod.pmr.' + (r.an - 1) + '.va', 'prod.pmr.' + (r.an - 1) + '.eva']);
    expect(r.cumul[0]).toBe('275 000 €');
    expect(r.cumul[1]).toBe('420 000 €');
    expect(r.fiche, 'le mur montre l’historique').toContain('2025-2026');
    expect(r.texte).toContain('PMR passés (VA + VAA VC) :');
    expect(r.texte).toContain('5 - Production — PMR en cours (' + cour + ')');
  });

  test('le cumul des PMR passés suit la frappe', async ({ page }) => {
    await ouvrir(page);
    await page.evaluate(() => {
      document.getElementById('lock').style.display = 'none';
      document.getElementById('app').style.display = 'grid';
      document.querySelectorAll('[data-v="mm"]').forEach(x => x.hidden = false);
      document.getElementById('v-mm').classList.add('on');
      document.getElementById('sm-moi').classList.add('on');
      MM_PRODUITS = []; MM_OBJ = {}; MM_SEM = mmSemCour();
      MM = { statut: 'brouillon', maj: null, donnees: { prod: {}, p: {}, c: {}, av: {}, sous: [], auto: {} } };
      document.getElementById('mmMoi').innerHTML = mmCorps(MM.donnees, '', false, MM_SEM);
      document.querySelectorAll('#mmMoi details').forEach(x => x.open = true);
    });
    const champs = await page.evaluate(() =>
      [...document.querySelectorAll('#mmMoi .mm-pmr input')].map(i => i.dataset.mm).filter(k => k.endsWith('.va')));
    await page.fill('#v-mm input[data-mm="' + champs[0] + '"]', '180000');
    await page.fill('#v-mm input[data-mm="' + champs[1] + '"]', '95000');
    const net = t => t.replace(/[\s\u00a0\u202f]+/g, ' ').trim();
    expect(net(await page.textContent('#mmPmrTP'))).toBe('275 000 €');
    // le cumul est remplacé cellule par cellule : le tableau n'est pas redessiné sous le curseur
    expect(await page.evaluate(() => document.activeElement.dataset.mm)).toBe(champs[1]);
  });

  test('les retours à la ligne saisis sont conservés à la lecture', async ({ page }) => {
    await ouvrir(page);
    const r = await rendre(page, DONNEES, 'Une difficulté\nsur deux lignes');
    expect(r.faits.replace(/ /g, ' ')).toContain('Julie : NC AV\nAlice');
    expect(r.blancFaits, 'faits marquants').toBe('pre-wrap');
    expect(r.blancFocus, 'focus de la semaine').toBe('pre-wrap');
    expect(r.blancMot, 'mot à la lignée').toBe('pre-wrap');
  });
});

/* ------------------------------------------------------------------ */
/* Le relevé automatique des invités (DM / Atelier Démarrage / 3 Jours) et la lisibilité du mur.
   Depuis le 14/09/2026, « EDM / DM » ne se saisit plus : il est lu dans le réseau. */
test.describe('Mail Manager — invités relevés et lecture du mur', () => {
  const j = n => {
    const d = new Date(); d.setDate(d.getDate() + n);
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  };
  // Pose un réseau minimal : moi, deux filleuls (un adhérent, un non), et quatre séances datées.
  async function poserReseau(page, dates) {
    return page.evaluate((D) => {
      document.getElementById('lock').style.display = 'none';
      document.getElementById('app').style.display = 'grid';
      MOI_ID = 20028;
      byId.set(20028, { id: 20028, name: 'Moi Test', parrain: 'Parrain', mgr: 'Manager', date: '2025-07-01' });
      const fil = [{ id: 30001, name: 'Invitée Nonadherente', parrain: 'Moi Test' },
                   { id: 30004, name: 'Filleul Adherent', parrain: 'Moi Test' }];
      fil.forEach(f => byId.set(f.id, f));
      children.set(norm('Moi Test'), fil);
      ADH.clear(); ADH.add(30004);            // l'adhérent n'est plus un invité
      A.length = 0; R.length = 0; F.length = 0; E.length = 0;
      const s = (id, titre, start, guests) => ({ id, th: '', thRaw: '', title: titre, start, end: start,
        lieu: 'Visio', pilotes: '', hor: '', siteId: null, max: 40, total: 5, guests, wait: [],
        link: '', pw: '', pub: '', hab: '', k: 'a', url: '#' });
      A.push(s(1, 'Découverte métier matinée', D.semPassee, [30001, 30004]),   // l'adhérent ne compte pas
             s(2, 'Atelier Démarrage', D.semPassee, [30001]),
             s(3, 'Découverte métier visio', D.semCours, [30001]),
             s(4, 'Clefs de la communication - Niveau 1', D.vieux, [20028]),   // une session que j'ai suivie
             s(5, 'Formation à venir', D.futurLoin, [20028]));                 // au-delà de 30 jours
      return true;
    }, dates);
  }

  test('EDM / DM ne se saisit plus à la main', async ({ page }) => {
    await ouvrir(page);
    const champs = await page.evaluate(() => MM_CPT.map(c => c[1]));
    expect(champs).toEqual(['R0', 'R1', 'R2', 'RX']);   // R3 fusionné dans RX le 02/11/2026   // « R-signature » retiré le 01/11/2026
    expect(champs, 'le compteur manuel a disparu').not.toContain('EDM / DM');
  });

  test('les invités en DM / AD / 3 Jours sont relevés par semaine et depuis le début', async ({ page }) => {
    await ouvrir(page);
    const sem = await page.evaluate(() => mmSemCour());
    // Dates prises par rapport au lundi de la semaine, pas à aujourd'hui : un dimanche, j(-4) tombait
    // dans la semaine en cours et j(1) dans la suivante (échec constaté le dimanche 27/09/2026).
    const semPassee = await page.evaluate((sem) => vAddDays(sem, -4), sem);
    await poserReseau(page, { semPassee, semCours: j(0), vieux: j(-200), futurLoin: j(120) });
    const a = await page.evaluate((sem) => mmAuto(sem), sem);
    // Sur la semaine et sur l'exercice, un filleul déjà adhérent n'est plus une invitée.
    expect(a.invP, 'semaine écoulée').toMatchObject({ dm: 1, ad: 1, jr: 0 });
    expect(a.invPN.dm).toEqual(['Invitée Nonadherente']);
    expect(a.invC, 'semaine en cours').toMatchObject({ dm: 1, ad: 0, jr: 0 });
    expect(a.inv, 'sur l’exercice').toMatchObject({ dm: 1, ad: 1, jr: 0 });
    // Depuis le début, on compte tout ce qu'on a fait venir : celle qui a signé depuis était bien
    // une invitée le jour de sa Découverte Métier (régression du 14/09/2026 au soir).
    expect(a.invT, 'le cumul inclut celles et ceux devenus adhérents').toMatchObject({ dm: 2, ad: 1, jr: 0 });
    expect(a.invTN.dm.sort()).toEqual(['Filleul Adherent', 'Invitée Nonadherente']);
  });

  test('un filleul inscrit à l’AD sans DM à son nom est compté en DM (cas d’Angélique, 28/09/2026)', async ({ page }) => {
    await ouvrir(page);
    const sem = await page.evaluate(() => mmSemCour());
    const semPassee = await page.evaluate((sem) => vAddDays(sem, -4), sem);
    await poserReseau(page, { semPassee, semCours: j(0), vieux: j(-200), futurLoin: j(120) });
    const a = await page.evaluate((D) => {
      const f = { id: 30009, name: 'Angélique Sansdm', parrain: 'Moi Test' };
      byId.set(f.id, f); children.get(norm('Moi Test')).push(f); ADH.add(f.id);
      A.push({ ...A[1], id: 9, start: D.vieux, end: D.vieux, guests: [30009] });   // AD seule, jamais de DM
      return mmAuto(mmSemCour());
    }, { vieux: j(-200) });
    expect(a.invT, 'depuis le début').toMatchObject({ dm: 3, ad: 2, jr: 0 });
    expect(a.invTN.dm).toContain('Angélique Sansdm');
  });

  test('une AD à venir ne compte ni sur l’exercice ni depuis le début (cas de Jordan, 28/09/2026)', async ({ page }) => {
    await ouvrir(page);
    const sem = await page.evaluate(() => mmSemCour());
    const semPassee = await page.evaluate((sem) => vAddDays(sem, -4), sem);
    await poserReseau(page, { semPassee, semCours: j(0), vieux: j(-200), futurLoin: j(120) });
    const a = await page.evaluate((D) => {
      A.push({ ...A[1], id: 10, start: D.futur, end: D.futur, guests: [30001] });   // AD dans 12 jours
      return mmAuto(mmSemCour());
    }, { futur: j(12) });
    expect(a.inv.ad, 'exercice : seule l’AD passée').toBe(1);
    expect(a.invT.ad, 'depuis le début : idem').toBe(1);
    expect(a.invC.ad, 'semaine en cours : pas concernée').toBe(0);
  });

  test('l’historique des sessions suivies remonte au début, et l’à-venir n’a plus d’horizon', async ({ page }) => {
    await ouvrir(page);
    const sem = await page.evaluate(() => mmSemCour());
    await poserReseau(page, { semPassee: j(-4), semCours: j(1), vieux: j(-200), futurLoin: j(120) });
    const a = await page.evaluate((sem) => mmAuto(sem), sem);
    // Avant, sp ne couvrait que la semaine écoulée et ag s'arrêtait à 30 jours.
    expect(a.sh.map(x => x.t), 'tout ce que j’ai suivi').toContain('Clefs de la communication - Niveau 1');
    expect(a.sp.map(x => x.t), 'la semaine écoulée reste à part').not.toContain('Clefs de la communication - Niveau 1');
    expect(a.ag.map(x => x.t), 'une session à 120 jours est bien listée').toContain('Formation à venir');
  });

  test('l’export texte détaille toutes les sessions suivies depuis le début', async ({ page }) => {
    await ouvrir(page);
    const t = await page.evaluate(() => {
      MM_OBJ = {}; MM_PRODUITS = [];
      return mmTexte({ p: {}, c: {}, av: {}, sous: [], prod: {}, auto: {
        sp: [{ d: '2026-09-12', t: 'Clefs de la communication - Niveau 1' }], sc: [], ag: [],
        sh: [{ d: '2026-05-03', t: 'Découverte métier visio' },
             { d: '2026-05-16', t: 'Atelier Démarrage' },
             { d: '2026-09-12', t: 'Clefs de la communication - Niveau 1' }] } },
        'Moi', mmSemCour());
    });
    // Avant, l'export ne donnait que le nombre : « Sessions suivies depuis le début : 3 ».
    expect(t).toContain('Sessions suivies depuis le début (3) :');
    expect(t, 'la plus récente d’abord').toContain(
      'Sessions suivies depuis le début (3) :\n'
      + '- 12/09/2026 : Clefs de la communication - Niveau 1\n'
      + '- 16/05/2026 : Atelier Démarrage\n'
      + '- 03/05/2026 : Découverte métier visio');
  });

  test('le mur range les objectifs une nature par ligne', async ({ page }) => {
    await ouvrir(page);
    const r = await page.evaluate(() => {
      document.getElementById('lock').style.display = 'none';
      const obj = { va_dec: 300000, va_pmr: 600000, eva_dec: 50000, clients_dec: 20,
                    filleuls_pmr: 12, dm_pmr: 10, r0sem_dec: 3, r1sem_dec: 2,
                    statut_dec: 'DEVMAN', statut_pmr: 'XMAN' };
      const d = { prod: { va: 30000, eva: 10000, clients: 10 }, p: {}, c: {}, av: {}, sous: [],
                  auto: { fil: 4, inv: { dm: 1 } } };
      const el = document.createElement('div');
      el.innerHTML = mmFiche(d, '', mmSemCour(), obj);
      const ligne = k => [...el.querySelectorAll('.l')].find(x => x.querySelector('.k').textContent.startsWith(k));
      return [...ligne('Objectifs').querySelectorAll('.kpi')]
        // le premier nœud texte d'une puce, c'est son intitulé (la valeur vit dans le <b>)
        .map(k => [...k.querySelectorAll('i')].map(i => i.childNodes[0].textContent.trim()));
    });
    // sept rangs, dans l'ordre demandé — les deux échéances d'une même nature restent ensemble
    expect(r).toHaveLength(7);
    expect(r[0].every(t => t.startsWith('VA + VAA personnel'))).toBe(true);
    expect(r[1].every(t => t.startsWith('VA + VAA équipe'))).toBe(true);
    expect(r[2].every(t => t.startsWith('Clients'))).toBe(true);
    expect(r[3].every(t => t.startsWith('Filleuls'))).toBe(true);
    expect(r[4].every(t => t.startsWith('Invités DM'))).toBe(true);
    expect(r[5].join(' ')).toMatch(/R0\/semaine.*R1\/semaine/);
    expect(r[6].every(t => t.startsWith('Statut'))).toBe(true);
  });
});

/* ------------------------------------------------------------------ */
test.describe('Mail Manager — saisie et vocabulaire', () => {
  async function rendreForm(page, donnees, auto) {
    return page.evaluate(({ d, a }) => {
      document.getElementById('lock').style.display = 'none';
      document.getElementById('app').style.display = 'grid';
      document.querySelectorAll('[data-v="mm"]').forEach(x => x.hidden = false);
      MM_PRODUITS = []; MM_OBJ = {}; MM_SEM = mmSemCour();
      const don = Object.assign({ p: {}, c: {}, av: {}, sous: [], prod: {}, auto: a }, d);
      MM = { statut: 'brouillon', maj: null, donnees: JSON.parse(JSON.stringify(don)) };
      const el = document.getElementById('mmMoi');
      el.innerHTML = mmCorps(MM.donnees, '', false, MM_SEM);
      const val = k => { const i = el.querySelector('input[data-mm="' + k + '"]'); return i ? i.value : null; };
      const pmr = el.querySelector('.mm-pmr-d');
      return {
        compteurs: ['p.r0', 'p.r1', 'c.r0', 'av.r0'].map(val),
        clients: val('prod.clients'),
        euros: [val('prod.va'), val('prod.vp')],
        pmrReplie: pmr ? !pmr.open : null,
        pmrResume: pmr ? pmr.querySelector('summary').textContent.replace(/[\s  ]+/g, ' ').trim() : '',
        pmrLignes: el.querySelectorAll('.mm-pmr tbody tr').length,
        fiche: mmFiche(JSON.parse(JSON.stringify(don)), '', MM_SEM, {}),
        texte: mmTexte(JSON.parse(JSON.stringify(don)), 'Moi', MM_SEM),
      };
    }, { d: donnees, a: auto });
  }

  test('les cases à compter s’ouvrent sur 0, les montants restent vides', async ({ page }) => {
    await ouvrir(page);
    const r = await rendreForm(page, {}, {});
    expect(r.compteurs, 'R0 / R1 de chaque semaine et les RDV d’avance').toEqual(['0', '0', '0', '0']);
    expect(r.clients, 'le nombre de clients est un entier').toBe('0');
    expect(r.euros, 'un montant vide reste vide — 0 € n’est pas une information').toEqual(['', '']);
  });

  test('les PMR passés tiennent sur une ligne repliée, cumul en résumé', async ({ page }) => {
    await ouvrir(page);
    const r = await rendreForm(page, { prod: { pmr: { 2025: { va: 180000, eva: 420000 }, 2024: { va: 95000 } } } }, {});
    expect(r.pmrReplie, 'replié par défaut : l’historique n’occupe pas l’écran').toBe(true);
    expect(r.pmrResume).toContain('PMR passés');
    expect(r.pmrResume).toContain('275 000 € personnel');
    expect(r.pmrResume).toContain('420 000 € équipe');
    // le détail reste accessible, une ligne par exercice, sans ligne « Cumul » en double
    expect(r.pmrLignes).toBeGreaterThanOrEqual(4);
    expect(r.pmrResume).not.toContain('Cumul');
  });

  test('un filleul est un adhérent ; les autres sont des invités', async ({ page }) => {
    await ouvrir(page);
    const auto = { fil: 5, filadh: 2, filN: ['Adhérente Une', 'Adhérent Deux'],
                   filIN: ['Invitée Trois', 'Invité Quatre', 'Invité Cinq'], inv: { dm: 1 } };
    const r = await rendreForm(page, {}, auto);
    const net = t => t.replace(/[\s  ]+/g, ' ');
    expect(net(r.fiche), 'le mur affiche le nombre réel de filleuls').toContain('Filleuls<b>2</b>');
    expect(net(r.fiche), 'plus de « dont adhérents »').not.toContain('dont adhérents');
    expect(net(r.fiche)).toContain('Invités pas encore adhérents<b>3</b>');
    expect(r.texte).toContain('- Filleuls : 2');
    expect(r.texte).toContain('- Invités pas encore adhérents : 3');
  });

  test('le Passage Manager ne compte pas deux fois la production personnelle', async ({ page }) => {
    await ouvrir(page);
    const jauge = (prod) => page.evaluate((prod) => {
      MM_OBJ = {}; MM_SEM = mmSemCour();
      MM = { statut: 'brouillon', maj: null,
             donnees: { prod, p: {}, c: {}, av: {}, sous: [], auto: { statut: 'BEMAN', fn: 8, ftot: 13 } } };
      const el = document.createElement('div');
      el.innerHTML = mmObjectifs();
      const j = [...el.querySelectorAll('.mm-j')].find(x => x.textContent.includes('Volume d’affaires'));
      return j.querySelector('.t').textContent.replace(/[\s\u00a0\u202f]+/g, ' ').trim();
    }, prod);

    // Le volume d'équipe englobe déjà le personnel : l'additionner comptait la production propre
    // deux fois. 84 690 personnel + 153 380 équipe donnait 238 070 € au lieu de 153 380 €.
    const avecEquipe = await jauge({ va: 16800, vaec: 67890, eva: 120000, evaec: 33380 });
    expect(avecEquipe).toContain('153 380 € / 500 000 € · 31 %');
    expect(avecEquipe).not.toContain('238 070');
    expect(avecEquipe, 'l’intitulé dit que le personnel est compris dedans').toContain('personnel compris');

    // Tant qu'aucune ligne d'équipe n'est renseignée, c'est la production personnelle qui compte.
    expect(await jauge({ va: 16800, vaec: 67890 })).toContain('84 690 € / 500 000 €');
    // Une équipe renseignée fait foi, même à zéro : c'est une déclaration, pas une absence.
    expect(await jauge({ va: 16800, vaec: 67890, eva: 0 })).toContain('0 € / 500 000 €');
  });

  test('l’objectif « filleuls » se mesure sur les adhérents', async ({ page }) => {
    await ouvrir(page);
    const r = await page.evaluate(() => {
      const d = { p: {}, c: {}, av: {}, sous: [], prod: {}, auto: { fil: 10, filadh: 3 } };
      const el = document.createElement('div');
      el.innerHTML = mmFiche(d, '', mmSemCour(), { filleuls_pmr: 6 });
      const i = [...el.querySelectorAll('.l')]
        .find(x => x.querySelector('.k').textContent.startsWith('Objectifs')).querySelector('i');
      return i.textContent.replace(/[\s  ]+/g, ' ');
    });
    // 3 adhérents sur 6 visés = 50 %. Avec les 10 filleuls déclarés on aurait lu 167 %.
    expect(r).toContain('50 %');
  });
});

test.describe('Mail Manager — encart « ma lignée » sur l’accueil', () => {
  // Ma descendance telle que la renvoie la RPC mm_ma_lignee : 7 personnes, 2 publiées.
  const LIG = [
    { membre_id: 40001, nom: 'Aline Publiee',  niveau: 1, parrain_id: 20028, statut: 'publie',    publie_le: '2026-01-05T08:10:00Z', serie: 3 },
    { membre_id: 40002, nom: 'Bruno Rien',     niveau: 1, parrain_id: 20028, statut: 'rien',      publie_le: null, serie: 0 },
    { membre_id: 40003, nom: 'Chloe Brouillon',niveau: 1, parrain_id: 20028, statut: 'brouillon', publie_le: null, serie: 0 },
    { membre_id: 40004, nom: 'Denis Niveau2',  niveau: 2, parrain_id: 40002, statut: 'rien',      publie_le: null, serie: 0 },
    { membre_id: 40005, nom: 'Emma Niveau2',   niveau: 2, parrain_id: 40002, statut: 'publie',    publie_le: '2026-01-05T09:00:00Z', serie: 1 },
    { membre_id: 40006, nom: 'Fanny Niveau3',  niveau: 3, parrain_id: 40004, statut: 'rien',      publie_le: null, serie: 0 },
    { membre_id: 40007, nom: 'Gael Niveau3',   niveau: 3, parrain_id: 40004, statut: 'rien',      publie_le: null, serie: 0 },
  ];

  test('l’encart est un arbre : niveau 1 par défaut, branches dépliables gardées en préférence (31/10/2026)', async ({ page }) => {
    const erreurs = await ouvrir(page);
    await poser(page, { atelier: ATELIER_SEMAINE_PASSEE, dm: '2099-01-01' });
    const r = await page.evaluate((L) => {
      VU.mml = undefined;
      MM_LIG = L; buildMMLignee();
      const el = document.getElementById('homeMMLig');
      const noms = () => [...el.querySelectorAll('.mml-r')].map(x => x.querySelector('.nm').firstChild.textContent);
      const bilan = [...el.querySelectorAll('.mml-r')][1].querySelector('.mml-b').textContent;
      const n1 = noms();
      el.querySelector('[data-mmltg="40002"]').click();
      const bruno = noms(), pref = Object.keys(VU.mml.s);
      el.querySelector('[data-mmltout="1"]').click();
      const tout = noms(), lib = el.querySelector('[data-mmltout]').textContent;
      el.querySelector('[data-mmltout="0"]').click();
      return { cache: el.hidden, compteur: el.querySelector('.mml-n').textContent, n1, bilan, bruno, pref, tout, lib, apres: noms(),
               tout_: el.querySelector('.mml-tout').getAttribute('href') };
    }, LIG);
    expect(r.cache).toBe(false);
    expect(r.compteur).toBe('2/7 publiés');
    expect(r.n1).toEqual(['Aline Publiee', 'Bruno Rien', 'Chloe Brouillon']);       // niveau 1, ordre alphabétique
    expect(r.bilan).toBe('4 en dessous · 1/4 publié');
    expect(r.bruno).toEqual(['Aline Publiee', 'Bruno Rien', 'Denis Niveau2', 'Emma Niveau2', 'Chloe Brouillon']);
    expect(r.pref).toEqual(['40002']);
    expect(r.tout).toEqual(['Aline Publiee', 'Bruno Rien', 'Denis Niveau2', 'Fanny Niveau3', 'Gael Niveau3', 'Emma Niveau2', 'Chloe Brouillon']);
    expect(r.lib).toBe('Tout replier');
    expect(r.apres.length).toBe(3);
    expect(r.tout_).toBe('#mail-manager?s=le-mur&f=ma-lignee');
    expect(erreurs).toEqual([]);
  });

  test('un mail manager publié ouvre sa fiche en lecture, sur la semaine en cours', async ({ page }) => {
    const erreurs = await ouvrir(page);
    await poser(page, { atelier: ATELIER_SEMAINE_PASSEE, dm: '2099-01-01' });
    const r = await page.evaluate(async (L) => {
      MM_LIG = [L[0], L[1]]; buildMMLignee();
      MM_SEM = vAddDays(mmSemCour(), -14);          // l'onglet était resté sur une semaine passée
      const a = document.querySelector('#homeMMLig a.mml-r');
      a.click();
      await new Promise(res => setTimeout(res, 150));
      return { href: a.getAttribute('href'), hash: location.hash, sem: MM_SEM === mmSemCour() };
    }, LIG);
    expect(r.href).toBe('#mail-manager?s=le-mur&v=40001');
    expect(r.hash).toContain('v=40001');
    expect(r.sem).toBe(true);
    expect(erreurs).toEqual([]);
  });

  test('sans descendance connectée, l’encart ne s’affiche pas', async ({ page }) => {
    await ouvrir(page);
    await poser(page, { atelier: ATELIER_SEMAINE_PASSEE, dm: '2099-01-01' });
    const cache = await page.evaluate(() => { MM_LIG = []; buildMMLignee(); const a = document.getElementById('homeMMLig').hidden;
                                              MM_LIG = null; buildMMLignee(); return a && document.getElementById('homeMMLig').hidden; });
    expect(cache).toBe(true);
  });

  test('le mur se filtre sur ma lignée et le filtre passe dans l’adresse', async ({ page }) => {
    const erreurs = await ouvrir(page);
    await poser(page, { atelier: ATELIER_SEMAINE_PASSEE, dm: '2099-01-01' });
    const r = await page.evaluate((L) => {
      MM_LIG = [L[0]];
      MM_MUR = [
        { membre_id: 40001, nom: 'Aline Publiee', participe: true, statut: 'publie', publie_le: '2026-01-05T08:10:00Z', serie: 3 },
        { membre_id: 50001, nom: 'Hors Lignee',  participe: true, statut: 'publie', publie_le: '2026-01-05T08:00:00Z', serie: 1 },
      ];
      MM_LIGNES = MM_MUR.map(p => ({ membre_id: p.membre_id, statut: 'publie', donnees: {} }));
      MM_FILTRE = ''; const tous = mmMur();
      MM_FILTRE = 'lignee'; const lig = mmMur();
      return { tous: tous.includes('Hors Lignee'), lig: lig.includes('Hors Lignee'), aline: lig.includes('Aline Publiee'),
               url: tabState('mm').get('f') };
    }, LIG);
    expect(r.tous).toBe(true);
    expect(r.lig).toBe(false);      // ni dans les pastilles, ni dans le tableau
    expect(r.aline).toBe(true);
    expect(r.url).toBe('ma-lignee');
    expect(erreurs).toEqual([]);
  });

  test('le tableau du mur affiche les dix colonnes demandées, et le nom ouvre le mail manager', async ({ page }) => {
    const erreurs = await ouvrir(page);
    await poser(page, { atelier: ATELIER_SEMAINE_PASSEE, dm: '2099-01-01' });
    const r = await page.evaluate(() => {
      MM_LIG = []; MM_FILTRE = '';
      MM_MUR = [
        { membre_id: 40001, nom: 'Aline Publiee', participe: true, statut: 'publie', publie_le: '2026-01-05T08:10:00Z', serie: 1 },
        { membre_id: 40002, nom: 'Bruno Publie',  participe: true, statut: 'publie', publie_le: '2026-01-05T08:20:00Z', serie: 1 },
        { membre_id: 40003, nom: 'Carla Brouillon', participe: true, statut: 'brouillon', serie: 1 },
      ];
      // « p.* » = la semaine écoulée, « prod.* » = l'exercice, « auto.inv » = les invités relevés
      const ligne = (id, p, prod, inv, invP) => ({ membre_id: id, statut: 'publie',
        donnees: { p, prod, auto: { inv, invP, statut: 'BEMAN', filadh: 7 } } });
      // les semaines précédentes de l'exercice : seules les publiées comptent, et pas l'exercice d'avant
      MM_EXO = [
        { membre_id: 40001, semaine: vAddDays(MM_SEM, -7), statut: 'publie', p: { r0: 10, r1: 1, rx: 2 } },
        { membre_id: 40001, semaine: vAddDays(MM_SEM, -14), statut: 'brouillon', p: { r0: 100 } },
        { membre_id: 40001, semaine: '2000-01-03', statut: 'publie', p: { r0: 1000 } },
        { membre_id: 40001, semaine: MM_SEM, statut: 'publie', p: { r0: 4 } },   // la fiche elle-même : une seule fois
      ];
      MM_LIGNES = [
        ligne(40001, { r0: 4, r1: 3, r2: 2, r2b: 1, r3: 9, rx: 5 }, { va: 12000, vaec: 3000 }, { dm: 2, ad: 1, jr: 0 }, { dm: 1 }),
        ligne(40002, { r0: 1, r1: 1, r2: 0, r2b: 2, r3: 4, rx: 0 }, { va: 500, vaec: 0 }, { dm: 0, ad: 3, jr: 4 }),
        { membre_id: 40003, statut: 'brouillon', donnees: { p: { r0: 99 } } },   // pas publié : hors tableau
      ];
      document.getElementById('mmMur').innerHTML = mmMur();
      const t = document.querySelector('#mmMur .mm-mw');
      // les montants français portent une espace insécable fine : on la ramène à une espace simple
      const lire = tr => [...tr.querySelectorAll('td')].map(td => td.textContent.replace(/[\u202f\u00a0]/g, ' ').trim());
      return {
        entetes: [...t.querySelectorAll('thead th')].map(th => th.textContent.replace(/\s+/g, ' ').trim()),
        aline: lire(t.querySelectorAll('tbody tr')[0]),
        bruno: lire(t.querySelectorAll('tbody tr')[1]),
        total: lire(t.querySelector('tbody tr.tot')),
        nLignes: t.querySelectorAll('tbody tr').length,
        lien: !!t.querySelector('tbody tr td .mm-lien[data-mmv="40001"]'),
        brouillon: t.textContent.includes('Carla'),
      };
    });
    expect(r.entetes).toEqual(['Personne', 'R0', 'R1', 'R2', 'RX',
      'VA + VAA VC perso', 'VA + VAA EC perso', 'DM', 'AD', '3 Jours']);
    // R-signature retiré le 01/11/2026 ; R3 n'est pas au mur. Semaine écoulée (depuis le début de l'exercice)
    expect(r.aline).toEqual(['Aline Publiee', '4 (14)', '3 (4)', '2 (2)', '5 (7)', '12 000 €', '3 000 €', '1 (2)', '0 (1)', '0 (0)']);
    expect(r.bruno).toEqual(['Bruno Publie', '1 (1)', '1 (1)', '0 (0)', '0 (0)', '500 €', '0 €', '0 (0)', '0 (3)', '0 (4)']);
    expect(r.total).toEqual(['Total (2)', '5 (15)', '4 (5)', '2 (2)', '5 (7)', '12 500 €', '3 000 €', '1 (2)', '0 (4)', '0 (4)']);
    expect(r.nLignes, 'deux publiés plus la ligne de total').toBe(3);
    expect(r.brouillon, 'un brouillon n’entre pas dans le tableau').toBe(false);
    expect(r.lien).toBe(true);
    expect(erreurs).toEqual([]);
  });

  test('un clic sur le nom dans le tableau ouvre le mail manager de la personne', async ({ page }) => {
    await ouvrir(page);
    await poser(page, { atelier: ATELIER_SEMAINE_PASSEE, dm: '2099-01-01' });
    const r = await page.evaluate(async () => {
      MM_LIG = []; MM_FILTRE = ''; MM_SUB = 'mur'; MM_LU = null;
      MM_MUR = [{ membre_id: 40001, nom: 'Aline Publiee', participe: true, statut: 'publie', publie_le: '2026-01-05T08:10:00Z', serie: 1 }];
      MM_LIGNES = [{ membre_id: 40001, statut: 'publie', donnees: { p: { r1: 3 }, auto: { statut: 'BEMAN' } } }];
      SB = { from: () => ({ select() { return this; }, eq() { return this; },
                            maybeSingle: async () => ({ data: null, error: null }) }) };
      document.getElementById('mmMur').innerHTML = mmMur();
      document.querySelector('#mmMur .mm-mw .mm-lien').click();
      await new Promise(r => setTimeout(r, 60));
      return { lu: MM_LU && MM_LU.id, nom: MM_LU && MM_LU.nom,
               fiche: document.getElementById('mmMur').textContent.includes('Retour au mur') };
    });
    expect(r.lu, 'le clic ouvre bien sa fiche').toBe(40001);
    expect(r.nom).toBe('Aline Publiee');
    expect(r.fiche).toBe(true);
  });

  test('la pastille de retard suit la descendance du serveur, pas l’arbre local', async ({ page }) => {
    await ouvrir(page);
    await poser(page, { atelier: ATELIER_SEMAINE_PASSEE, dm: '2099-01-01' });
    const r = await page.evaluate(() => {
      if (todayIso <= mmSemCour()) return 'lundi';
      // Jeu d'essai pessimiste : l'arbre local connaît 30004 comme filleul, mais le serveur ne le
      // renvoie pas (compte non rattaché, ou hors de ma descendance) — il ne doit pas compter.
      MM_LIG = [{ membre_id: 40002, nom: 'Bruno Rien', niveau: 1, statut: 'rien', serie: 0 }];
      MM_MUR = [
        { membre_id: 40002, nom: 'Bruno Rien', participe: true, statut: 'rien', serie: 0 },
        { membre_id: 30004, nom: 'Filleul Adherent', participe: true, statut: 'rien', serie: 0 },
      ];
      return mmEnRetard().map(p => p.membre_id);
    });
    if (r === 'lundi') test.skip(true, 'la pastille ne s’allume qu’à partir du mardi');
    expect(r).toEqual([40002]);
  });
});

/* ------------------------------------------------------------------ */
test.describe('Ressources — simulateurs et courriers', () => {
  // Onglet ajouté le 15/09/2026. Les calculs reprennent les classeurs de Florian : les valeurs
  // attendues ci-dessous sont celles que calcule Excel sur les mêmes hypothèses.
  const entrer = (page, hash) => page.evaluate((h) => {
    document.getElementById('lock').style.display = 'none';
    document.getElementById('app').style.display = 'grid';
    window.__booted = true;
    if (h) { location.hash = h; routeHash(); } else { showTab('res'); curTab = 'res'; }
    return (document.querySelector('section.view.on') || {}).id;
  }, hash);

  test('assurance vie : même épargne acquise que le classeur « Épargne acquise »', async ({ page }) => {
    const erreurs = await ouvrir(page);
    await entrer(page);
    const r = await page.evaluate(() => {
      const d = RS_SIMS.find(t => t.id === 'av');
      const v = Object.assign({}, rsVals(d), { age: 0, init: 700, mens: 150, rdt: 5.5, frais: 1, fv: 4.8, fg: 1, cmp: 0 });
      const an = n => { const o = d.calc(Object.assign({}, v, { duree: n })); return o.table.rows[n - 1]; };
      return { un: an(1), huit: an(8) };
    });
    const sp = s => s.replace(/\s/g, ' ');       // séparateur de milliers : espace fine insécable
    expect(sp(r.un[r.un.length - 1])).toBe('2 443 €');       // Excel : 2 443,03
    expect(sp(r.huit[r.huit.length - 1])).toBe('17 298 €');  // Excel : 17 298,49
    expect(erreurs).toEqual([]);
  });

  test('assurance vie simple (par défaut) : les chiffres du « Simulateur Ass. Vie V1 »', async ({ page }) => {
    // Classeur de Florian : 41 ans, 3 000 € de capital, 100 €/mois, 4,5 % net, sans frais.
    const erreurs = await ouvrir(page);
    await entrer(page);
    const r = await page.evaluate(() => {
      const d = RS_SIMS.find(t => t.id === 'av');
      const v0 = rsVals(d);
      const defauts = { frais: v0.frais, rachat: v0.rachat, cmp: v0.cmp };
      const v = Object.assign({}, v0, { age: 41, init: 3000, mens: 100, rdt: 4.5, duree: 48 });
      const o = d.calc(v);
      const ligne = n => o.table.rows[n - 1];
      return { defauts, h: o.table.h, l1: ligne(1), l10: ligne(10), l20: ligne(20), l48: ligne(48),
               kpis: o.kpis.map(k => k.k), tables: (o.tables || []).length };
    });
    const sp = a => a.map(x => String(x).replace(/\s/g, ' '));
    expect(r.defauts).toEqual({ frais: 0, rachat: 0, cmp: 0 });
    expect(r.h).toEqual(['Année', 'Âge', 'Capital début d’année', 'Versements de l’année', 'Versements cumulés', 'Intérêts de l’année', 'Intérêts cumulés', 'Capital constitué']);
    // Excel : 1 | 41 | 3 000 | 4 200 | 4 200 | 164,25 | 164,25 | 4 364,25
    expect(sp(r.l1)).toEqual(['1', '41', '3 000 €', '4 200 €', '4 200 €', '164 €', '164 €', '4 364 €']);
    expect(sp(r.l10).slice(-1)).toEqual(['19 764 €']);    // Excel : 19 764,19
    expect(sp(r.l20).slice(-3)).toEqual(['1 948 €', '18 798 €', '45 798 €']);   // Excel : 1 948,50 · 18 798,46 · 45 798,46
    expect(sp(r.l48).slice(-1)).toEqual(['223 446 €']);   // Excel : 223 446,29
    expect(r.kpis).toEqual(['Capital constitué', 'Versements cumulés', 'Intérêts cumulés']);
    expect(r.tables).toBe(0);
    expect(erreurs).toEqual([]);
  });

  test('assurance vie : les options frais, rachat au terme et comparaison s’activent à la demande', async ({ page }) => {
    const erreurs = await ouvrir(page);
    await entrer(page, '#ressources');
    const r = await page.evaluate(() => {
      const vis = k => { const e = document.querySelector('#rsForm [data-f="' + k + '"]'); return !!e && !e.hidden; };
      const cocher = k => { const e = document.querySelector('#rsForm [data-k="' + k + '"]'); e.checked = true; e.dispatchEvent(new Event('change', { bubbles: true })); e.dispatchEvent(new Event('input', { bubbles: true })); };
      const avant = { fv: vis('fv'), couple: vis('couple'), rdt2: vis('rdt2'), rachat: !!document.querySelector('#rsOut .rs-rachat') };
      cocher('frais'); cocher('rachat');
      const apres = { fv: vis('fv'), fg: vis('fg'), couple: vis('couple'), fv2: vis('fv2'),
        rachat: [...document.querySelectorAll('#rsOut .rs-rachat td:first-child')].map(td => td.textContent),
        kpis: [...document.querySelectorAll('#rsOut .rs-kpi .k')].map(x => x.textContent),
        th: [...document.querySelectorAll('#rsOut details .rs-tbl th')].map(x => x.textContent) };
      cocher('cmp');
      const cmp = { rdt2: vis('rdt2'), fv2: vis('fv2'), kpis: [...document.querySelectorAll('#rsOut .rs-kpi .k')].map(x => x.textContent) };
      return { avant, apres, cmp, hash: hashFor('res') };
    });
    expect(r.avant).toEqual({ fv: false, couple: false, rdt2: false, rachat: false });
    expect(r.apres.fv && r.apres.fg && r.apres.couple).toBe(true);
    expect(r.apres.fv2).toBe(false);
    expect(r.apres.th).toContain('Frais cumulés');
    expect(r.apres.kpis).toEqual(['Capital constitué', 'Versements cumulés', 'Gains nets de frais', 'Frais payés', 'Net perçu au rachat', 'Rendement net annualisé']);
    // durée par défaut 15 ans : plus de 8 ans, donc abattement puis 7,5 %
    expect(r.apres.rachat).toEqual(['Capital racheté', 'dont versements (non imposés)', 'dont gains', 'Abattement annuel (personne seule)', 'Gains imposables', 'Impôt sur le revenu (7,5 %)', 'Prélèvements sociaux (17,2 % des gains)', 'Net perçu']);
    expect(r.cmp.rdt2 && r.cmp.fv2).toBe(true);
    expect(r.cmp.kpis[1]).toBe('Contrat 2 au terme');
    expect(r.hash).toContain('frais=1');
    expect(r.hash).toContain('rachat=1');
    expect(erreurs).toEqual([]);
  });

  test('assurance vie : fiscalité du rachat au terme, avant et après 8 ans', async ({ page }) => {
    await ouvrir(page);
    await entrer(page);
    const r = await page.evaluate(() => {
      const d = RS_SIMS.find(t => t.id === 'av');
      const base = Object.assign({}, rsVals(d), { age: 0, init: 10000, mens: 0, rdt: 5, rachat: 1 });
      const net = o => o.tables[0].tot[1];
      const lig = o => Object.fromEntries(o.tables[0].rows);
      const cinq = d.calc(Object.assign({}, base, { duree: 5 }));
      const dix = d.calc(Object.assign({}, base, { duree: 10 }));
      const dixC = d.calc(Object.assign({}, base, { duree: 10, couple: '2' }));
      return { cinq: lig(cinq), netCinq: net(cinq), dix: lig(dix), netDix: net(dix), netDixC: net(dixC) };
    });
    const sp = s => String(s).replace(/\s/g, ' ');
    // 10 000 € à 5 % sans versement : 12 762,82 € à 5 ans → gains 2 762,82 ; 12,8 % = 353,64 ; 17,2 % = 475,21
    expect(sp(r.cinq['dont gains'])).toBe('2 763 €');
    expect(sp(r.cinq['Impôt sur le revenu (prélèvement forfaitaire 12,8 %)'])).toBe('− 354 €');
    expect(sp(r.netCinq)).toBe('11 934 €');
    // 10 ans : 16 288,95 € → gains 6 288,95 ; abattement 4 600 → 1 688,95 × 7,5 % = 126,67 ; PS 1 081,70
    expect(sp(r.dix['Abattement annuel (personne seule)'])).toBe('− 4 600 €');
    expect(sp(r.dix['Impôt sur le revenu (7,5 %)'])).toBe('− 127 €');
    expect(sp(r.netDix)).toBe('15 081 €');
    expect(sp(r.netDixC)).toBe('15 207 €');   // couple : gains entièrement couverts par 9 200 €
  });

  test('assurance vie : un ancien lien avec des frais dans l’adresse réactive l’option', async ({ page }) => {
    await ouvrir(page);
    const r = await page.evaluate(() => {
      document.getElementById('lock').style.display = 'none';
      document.getElementById('app').style.display = 'grid';
      window.__booted = true;
      location.hash = '#ressources?fv=2&rdt=4'; routeHash();
      const v1 = Object.assign({}, rsVals(RS_SIMS.find(t => t.id === 'av')));
      location.hash = '#ressources?rdt=4'; routeHash();
      const v2 = Object.assign({}, rsVals(RS_SIMS.find(t => t.id === 'av')));
      return { f1: v1.frais, fv1: v1.fv, f2: v2.frais };
    });
    expect(r).toEqual({ f1: 1, fv1: 2, f2: 0 });
  });

  test('valeurs par défaut : assurance vie 4,5 % net, SCPI 5 % distribués et 100 % des dividendes réinvestis', async ({ page }) => {
    await ouvrir(page);
    await entrer(page);
    const r = await page.evaluate(() => {
      const av = rsVals(RS_SIMS.find(t => t.id === 'av')), sc = rsVals(RS_SIMS.find(t => t.id === 'scpi'));
      return { av: av.rdt, scpi: sc.rdt, reinv: sc.reinv, pr: sc.pr };
    });
    expect(r).toEqual({ av: 4.5, scpi: 5, reinv: 1, pr: 100 });
  });

  test('SCPI : une part seulement des dividendes réinvestie, le reste perçu', async ({ page }) => {
    const erreurs = await ouvrir(page);
    await entrer(page, '#ressources?outil=scpi');
    const r = await page.evaluate(() => {
      const d = RS_SIMS.find(t => t.id === 'scpi');
      const base = Object.assign({}, rsVals(d), { prix: 250, parts: 20, mens: 200, rdt: 5.5, dj: 6, duree: 5, dr: 35, reinv: 1 });
      const cent = d.calc(Object.assign({}, base, { pr: 100 })), moitie = d.calc(Object.assign({}, base, { pr: 50 }));
      const zero = d.calc(Object.assign({}, base, { pr: 0 })), sans = d.calc(Object.assign({}, base, { reinv: 0 }));
      const kpi = (o, k) => o.kpis.find(x => x.k === k).v;
      const cocher = document.querySelector('#rsForm [data-f="pr"]');
      return { cap2: [cent.table.rows[1][5], moitie.table.rows[1][5]], reinv1: moitie.table.rows[1][3],
               netM: kpi(moitie, 'Rendement global si revente'), zero: JSON.stringify(zero.table.rows) === JSON.stringify(sans.table.rows),
               champ: !!cocher && !cocher.hidden };
    });
    const sp = s => String(s).replace(/\s/g, ' ');
    expect(sp(r.cap2[0])).toBe('8 757 €');     // 100 % : 6 200 + 2 400 + 156,75
    expect(sp(r.cap2[1])).toBe('8 678 €');     // 50 % : 6 200 + 2 400 + 78,38
    expect(sp(r.reinv1)).toBe('2 478 €');      // versement de l'an 2 : 2 400 + 78,38 réinvestis
    expect(r.zero).toBe(true);                 // 0 % réinvesti = pas de réinvestissement
    expect(r.champ).toBe(true);
    expect(erreurs).toEqual([]);
  });

  test('Girardin : la réduction et l’apport se calculent l’un l’autre (2 750 € à 10 % → 3 025 €)', async ({ page }) => {
    const erreurs = await ouvrir(page);
    await entrer(page, '#ressources?outil=girardin');
    const val = k => page.inputValue('#rsForm [data-k="' + k + '"]');
    const kpi = () => page.$$eval('#rsOut .rs-kpi .v', l => l.map(x => x.textContent.replace(/\s/g, ' ')));
    // valeurs par défaut : l'exemple de Florian
    expect(await val('rdt')).toBe('10');
    expect(await val('app')).toBe('2750');
    expect(await val('red')).toBe('3025');
    // saisir l'apport → réduction
    await page.fill('#rsForm [data-k="app"]', '5000');
    expect(await val('red')).toBe('5500');
    expect((await kpi()).slice(0, 3)).toEqual(['5 500 €', '5 000 €', '500 €']);
    // saisir la réduction → apport
    await page.fill('#rsForm [data-k="red"]', '3025');
    expect(await val('app')).toBe('2750');
    // changer la rentabilité recalcule l'apport (la réduction reste celle saisie)
    await page.fill('#rsForm [data-k="rdt"]', '12');
    expect(await val('red')).toBe('3025');
    expect(await val('app')).toBe('2700.89');
    // puis revenir à l'apport : c'est la réduction qui suit
    await page.fill('#rsForm [data-k="app"]', '2750');
    await page.fill('#rsForm [data-k="rdt"]', '10');
    expect(await val('red')).toBe('3025');
    // les notes disent le report de l'excédent sur 5 ans et la fraction retenue dans le plafond des niches
    const notes = await page.$eval('#rsOut .rs-notes', n => n.textContent.replace(/\s/g, ' '));
    expect(notes).toContain('5 années suivantes');
    expect(notes).toContain('44 %');
    expect(notes).toContain('34 %');
    expect(notes).toContain('52 941 €');
    expect(erreurs).toEqual([]);
  });

  test('SCPI : dividendes et réinvestissement conformes au classeur « SCPI »', async ({ page }) => {
    await ouvrir(page);
    await entrer(page);
    const r = await page.evaluate(() => {
      const d = RS_SIMS.find(t => t.id === 'scpi');
      const base = Object.assign({}, rsVals(d), { prix: 250, parts: 20, mens: 200, rdt: 5.5, dj: 6, duree: 5, dr: 35 });
      const sans = d.calc(Object.assign({}, base, { reinv: 0 })).table.rows;
      const avec = d.calc(Object.assign({}, base, { reinv: 1 })).table.rows;
      return { div1: sans[0][6], cap2: avec[1][5], div2: sans[1][6] };
    });
    const sp = s => s.replace(/\s/g, ' ');
    expect(sp(r.div1)).toBe('157 €');        // 156,75
    expect(sp(r.div2)).toBe('360 €');        // 360,25
    expect(sp(r.cap2)).toBe('8 757 €');      // 8 756,75 : le dividende de l'an 1 est réinvesti
  });

  test('objectif d’activité : 4,2 R1 par semaine comme dans « Projection »', async ({ page }) => {
    await ouvrir(page);
    await entrer(page);
    const k = await page.evaluate(() => RS_SIMS.find(t => t.id === 'activite').calc({ va: 500000, vpm: 1800, panier: 5000, conv: 48.5, sem: 47 }).kpis);
    expect(k[3].v).toBe('4,2');
    expect(k[1].v).toBe('96');
  });

  test('chaque simulateur et chaque courrier se rend sans erreur, y compris sur téléphone', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const erreurs = await ouvrir(page);
    await entrer(page);
    const r = await page.evaluate(() => {
      const res = [];
      RS_SIMS.forEach(t => { rsOuvrirSim(t.id); res.push([t.id, document.querySelectorAll('#rsOut .rs-kpi').length, document.documentElement.scrollWidth]); });
      showResSub('doc');
      RS_DOCS.forEach(t => { rsOuvrirDoc(t.id); res.push([t.id, document.querySelectorAll('#rsPaper p').length, document.documentElement.scrollWidth]); });
      return res;
    });
    for (const [id, n, w] of r) {
      expect(n, id + ' ne rend rien').toBeGreaterThan(0);
      expect(w, id + ' déborde en largeur sur téléphone').toBeLessThanOrEqual(390);
    }
    expect(erreurs).toEqual([]);
  });

  test('courriers : l’établissement destinataire est aligné à droite comme « Fait à », à l’écran et dans le Word', async ({ page }) => {
    await page.setViewportSize({ width: 1300, height: 900 });
    const erreurs = await ouvrir(page);
    await entrer(page);
    const r = await page.evaluate(() => {
      showResSub('doc');
      return RS_DOCS.map(t => { rsOuvrirDoc(t.id);
        const d = document.querySelector('#rsPaper .dest'), f = document.querySelector('#rsPaper .dt');
        return { id: t.id, dest: d ? getComputedStyle(d).textAlign : null, dt: f ? getComputedStyle(f).textAlign : null,
          bordD: d ? Math.round(d.getBoundingClientRect().right) : null, bordF: f ? Math.round(f.getBoundingClientRect().right) : null }; });
    });
    for (const x of r.filter(x => x.dest)) {
      expect(x.dest, x.id).toBe('right');
      expect(x.dt, x.id).toBe('right');
      expect(Math.abs(x.bordD - x.bordF), x.id + ' : bords droits différents').toBeLessThanOrEqual(1);
    }
    const xml = await page.evaluate(() => rsDocxXml([{ t: 'Banque X', c: 'dest' }, { t: 'Fait à Nantes', c: 'dt' }]));
    expect((xml.match(/<w:jc w:val="right"\/>/g) || []).length).toBe(2);
    expect(xml).not.toContain('w:left="5100"');
    expect(erreurs).toEqual([]);
  });

  // 01/11/2026 : vrai PDF (jsPDF), sans l'adresse de la page ni la date que le navigateur imprime en marge.
  // Les bibliothèques sont servies depuis node_modules : le test ne dépend pas du réseau.
  const bibliosPdf = async (page) => {
    await page.route('**/jspdf.umd.min.js', r => r.fulfill({ path: require.resolve('jspdf/dist/jspdf.umd.min.js'), contentType: 'text/javascript' }));
    await page.route('**/html2canvas.min.js', r => r.fulfill({ path: require.resolve('html2canvas/dist/html2canvas.min.js'), contentType: 'text/javascript' }));
  };
  test('PDF d’un courrier : un vrai fichier, en texte, sans en-tête ni pied de page du navigateur', async ({ page }) => {
    await page.setViewportSize({ width: 1300, height: 900 });
    const erreurs = await ouvrir(page);
    await bibliosPdf(page);
    await entrer(page);
    await page.evaluate(() => { showResSub('doc'); rsOuvrirDoc('heb');
      const def = rsDef('heb'); Object.assign(rsVals(def), { prenom: 'Jeanne', nom: 'Martin', adr: '3 rue des Lilas', cpv: '44000 Nantes' }); rsApercu(); });
    const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#rsPdfD')]);
    if (!page.url().startsWith('file:')) expect(dl.suggestedFilename()).toBe('Attestation d\'hébergement - Martin.pdf');
    const buf = fs.readFileSync(await dl.path());
    expect(buf.slice(0, 5).toString()).toBe('%PDF-');
    const txt = (await require('pdf-parse')(buf)).text;
    expect(txt).toContain('Jeanne MARTIN');
    expect(txt).toContain('Fait à Nantes');
    expect(txt).not.toMatch(/file:|https?:|index\.html|mykairos/);
    expect(await page.textContent('#rsPdfD')).toBe('📄 PDF');
    expect(erreurs).toEqual([]);
  });
  test('PDF d’une simulation : un vrai fichier A4, sans passer par la fenêtre d’impression', async ({ page }) => {
    await page.setViewportSize({ width: 1300, height: 900 });
    const erreurs = await ouvrir(page);
    await bibliosPdf(page);
    await entrer(page);
    await page.evaluate(() => { showResSub('sim'); rsOuvrirSim('av'); window.__imprime = 0; window.print = () => window.__imprime++; });
    const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 20000 }), page.click('#rsPdf')]);
    const buf = fs.readFileSync(await dl.path());
    expect(buf.slice(0, 5).toString()).toBe('%PDF-');
    const info = await require('pdf-parse')(buf);
    expect(info.numpages).toBeGreaterThanOrEqual(1);
    expect(info.text).not.toMatch(/file:|https?:|mykairos/);
    expect(await page.evaluate(() => document.querySelectorAll('iframe[aria-hidden]:not(#rsFrame)').length)).toBe(0);
    expect(erreurs).toEqual([]);
  });

  test('les hypothèses d’un simulateur passent dans l’adresse, jamais les champs d’un courrier', async ({ page }) => {
    await ouvrir(page);
    const vue = await entrer(page, '#ressources?outil=per&rdt=4');
    expect(vue).toBe('v-res');
    const r = await page.evaluate(async () => {
      const avant = { outil: RS_SIM, rdt: RS_VAL.per.rdt, champ: document.getElementById('rs_per_rdt').value };
      const i = document.getElementById('rs_per_vp');
      i.value = '3000'; i.dispatchEvent(new Event('input', { bubbles: true }));
      await new Promise(ok => setTimeout(ok, 20));
      const hSim = location.hash;
      showResSub('doc'); rsOuvrirDoc('avt'); curTab = 'res';
      const n = document.getElementById('rs_avt_nom');
      n.value = 'Durand'; n.dispatchEvent(new Event('input', { bubbles: true }));
      await new Promise(ok => setTimeout(ok, 20));
      return { avant, hSim, hDoc: location.hash, apercu: document.getElementById('rsPaper').textContent };
    });
    expect(r.avant).toEqual({ outil: 'per', rdt: 4, champ: '4' });
    expect(r.hSim).toContain('outil=per');
    expect(r.hSim).toContain('vp=3000');
    expect(r.hDoc).toContain('modele=rachat-total-assurance-vie');
    expect(r.hDoc).not.toContain('Durand');
    expect(r.apercu).toContain('DURAND');
  });

  test('le courrier Word est un .docx valide qui contient le texte saisi', async ({ page }) => {
    await ouvrir(page);
    await entrer(page, '#ressources?s=courriers&modele=cloture-livret');
    await page.fill('#rs_livret_prenom', 'Léa');
    await page.fill('#rs_livret_nom', 'Durand');
    const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#rsDocx')]);
    // en file:// Chromium ignore le nom proposé pour un blob ; en ligne, le fichier porte ce nom
    if (!page.url().startsWith('file:')) expect(dl.suggestedFilename()).toBe('Clôture de livret - Durand.docx');
    expect(await page.evaluate(() => rsNomFichier(rsDef('livret')))).toBe('Clôture de livret - Durand');
    const f = path.join(require('os').tmpdir(), 'kairos-test.docx');
    await dl.saveAs(f);
    const py = require('child_process').spawnSync('python3', ['-c', [
      'import sys, zipfile, xml.dom.minidom as m',
      'z = zipfile.ZipFile(sys.argv[1]); assert z.testzip() is None',
      'for n in z.namelist():',
      '    if n.endswith(".xml") or n.endswith(".rels"): m.parseString(z.read(n))',
      'print(z.read("word/document.xml").decode())'].join('\n'), f], { encoding: 'utf8' });
    test.skip(py.error && py.error.code === 'ENOENT', 'python3 absent');
    expect(py.status, py.stderr).toBe(0);
    expect(py.stdout).toContain('Léa DURAND');
    expect(py.stdout).toContain('Livret A');
    expect(py.stdout).toContain('w:highlight');          // le numéro manquant reste surligné
  });

  // Crédit immobilier revu le 24/09/2026 : chiffres relevés sur le simulateur du confrère (captures).
  const credit = (page, o) => page.evaluate((o) => {
    const d = RS_SIMS.find(t => t.id === 'credit');
    const r = d.calc(Object.assign({}, rsVals(d), { rev: 0, chg: 0, apport: 0, fdos: 0, fgar: 0, fcou: 0, hor: 5 }, o));
    const k = {}; r.kpis.forEach(x => k[x.k] = x.v.replace(/\s/g, ' '));
    return { k, an1: r.table.rows[0].map(x => String(x).replace(/\s/g, ' ')), cmp: r.tables[0].rows, mois: r.tableM.rows.length, series: r.chart.series.map(x => x.n) };
  }, o);

  test('crédit : je saisis la mensualité (assurance incluse) → capital empruntable, intérêts, CRD à 5 ans', async ({ page }) => {
    const erreurs = await ouvrir(page);
    await entrer(page);
    const a = await credit(page, { mode: 'mens', mensu: 1000, minc: 'inc', duree: 25, taux: 3.5, ass: 0.34, assmode: 'ini' });
    expect(a.k['Capital empruntable']).toBe('189 051 €');
    expect(a.k['Mensualité hors assurance']).toBe('946,43 €');
    expect(a.k['Coût des intérêts']).toBe('94 879 €');
    expect(a.k['Coût de l’assurance']).toBe('16 069 €');
    expect(a.k['Coût total du crédit']).toBe('110 948 €');
    expect(a.k['Capital restant dû à 5 ans']).toBe('163 190 €');
    expect(a.k['Capital amorti à 5 ans']).toBe('25 861 €');
    const b = await credit(page, { mode: 'mens', mensu: 1000, minc: 'inc', duree: 25, taux: 3.7, ass: 0.30, assmode: 'ini' });
    expect([b.k['Capital empruntable'], b.k['Mensualité hors assurance'], b.k['Coût des intérêts'], b.k['Coût de l’assurance'],
            b.k['Capital restant dû à 5 ans'], b.k['Capital amorti à 5 ans']])
      .toEqual(['186 423 €', '953,39 €', '99 595 €', '13 982 €', '161 513 €', '24 910 €']);
    // capital amorti / intérêts / assurance séparés, année par année et mois par mois
    expect(a.series).toEqual(['Capital amorti', 'Intérêts', 'Assurance']);
    expect(a.mois).toBe(300);
    expect(a.an1[1]).toBe('1 000,00 €');                // échéance constante, assurance comprise
    expect(a.cmp.map(r => r[0])).toEqual(['10 ans', '15 ans', '20 ans', '25 ans (votre durée)']);
    expect(a.cmp.map(r => r[1])).toEqual(['3,20 %', '3,30 %', '3,40 %', '3,50 %']);
    expect(erreurs).toEqual([]);
  });

  test('crédit : je saisis le capital, hors assurance, assurance dégressive, ancien lien', async ({ page }) => {
    const erreurs = await ouvrir(page);
    await entrer(page);
    const c = await credit(page, { mode: 'cap', montant: 200000, duree: 20, taux: 3, ass: 0, assmode: 'ini' });
    expect(c.k['Mensualité']).toBe('1 109,20 €');       // 200 000 € à 3 % sur 20 ans
    const h = await credit(page, { mode: 'mens', mensu: 1109.2, minc: 'hors', duree: 20, taux: 3, ass: 0.3 });
    expect(h.k['Capital empruntable']).toBe('200 000 €'); // hors assurance : 1 109,20 € ne couvre que la part crédit → on retrouve les 200 000 €
    const i = await credit(page, { mode: 'cap', montant: 200000, duree: 20, taux: 3, ass: 0.3, assmode: 'ini' });
    const d = await credit(page, { mode: 'cap', montant: 200000, duree: 20, taux: 3, ass: 0.3, assmode: 'crd' });
    const n = s => +s.replace(/[^\d,]/g, '').replace(',', '.');
    expect(n(i.k['Coût de l’assurance'])).toBe(12000);    // 200 000 × 0,3 % × 20 ans
    expect(n(d.k['Coût de l’assurance'])).toBeLessThan(7000); // dégressive : sur le capital restant dû
    // lien d'avant la refonte : un montant sans mode = « je saisis le capital »
    await page.evaluate(() => { location.hash = '#ressources?outil=credit-immobilier&montant=250000'; routeHash(); });
    expect(await page.evaluate(() => rsVals(rsDef('credit')).mode)).toBe('cap');
    expect(await page.locator('#rs_credit_montant').isVisible()).toBe(true);
    expect(await page.locator('#rs_credit_mensu').isVisible()).toBe(false);
    expect(erreurs).toEqual([]);
  });

  // Assurance vie — options ajoutées le 24/09/2026 (livret, rachat partiel, date de souscription, scénarios)
  const av = (page, o) => page.evaluate((o) => {
    const d = RS_SIMS.find(t => t.id === 'av');
    const r = d.calc(Object.assign({}, rsVals(d), { age: 0, frais: 0, rachat: 0, cmp: 0, liv: 0, dsous: '' }, o));
    const k = {}; r.kpis.forEach(x => k[x.k] = x.v.replace(/\s/g, ' '));
    const sp = a => a.map(x => String(x).replace(/\s/g, ' '));
    return { k, h: r.table.h, rows: r.table.rows.map(sp), hl: r.table.hl || null, x: r.chart.x, series: r.chart.series.map(x => x.n),
             tables: (r.tables || []).map(t => ({ t: t.t, rows: t.rows.map(sp), tot: sp(t.tot || []) })), notes: r.notes.join(' | '), warn: r.warn || '' };
  }, o);

  test('assurance vie : comparaison avec un livret réglementé', async ({ page }) => {
    const erreurs = await ouvrir(page);
    await entrer(page);
    const r = await av(page, { init: 10000, mens: 0, duree: 1, rdt: 4.5, liv: 1, livt: 'a' });
    expect(r.k['Livret A au terme']).toBe('10 170 €');                  // 10 000 × 1,7 %
    expect(r.k['Avantage de l’assurance vie']).toBe('+280 €');          // 10 450 − 10 170
    expect(r.series).toEqual(['Assurance vie', 'Livret A', 'Versements']);
    expect(r.h.slice(-2)).toEqual(['Livret A', 'Écart AV − livret']);
    const lep = await av(page, { init: 20000, mens: 0, duree: 1, rdt: 4.5, liv: 1, livt: 'lep' });
    expect(lep.k['LEP au terme']).toBe('20 500 €');
    expect(lep.warn).toContain('plafond du LEP');
    expect(erreurs).toEqual([]);
  });

  test('assurance vie : rachat partiel — quote-part de gains, année au choix, le contrat continue', async ({ page }) => {
    const erreurs = await ouvrir(page);
    await entrer(page);
    // 10 000 € à 10 %, rachat de 5 000 € en année 5 (< 8 ans) : gains 6 105,10 sur 16 105,10
    const r = await av(page, { init: 10000, mens: 0, duree: 10, rdt: 10, rachat: 1, rtype: 'partiel', rmt: 5000, ran: 5 });
    const t = r.tables[0];
    expect(t.t).toBe('Rachat partiel en année 5 (5 ans)');
    expect(t.rows[2]).toEqual(['dont gains (quote-part de 37,9 %)', '1 895 €']);
    expect(t.tot).toEqual(['Net perçu', '4 431 €']);                     // − 12,8 % et − 17,2 % sur 1 895,39
    expect(r.k['Capital restant après le rachat']).toBe('11 105 €');
    expect(r.k['Capital constitué']).toBe('17 885 €');                  // 11 105,10 × 1,1⁵
    expect(r.hl.indexOf(true)).toBe(4);
    // au terme, après 8 ans : l'abattement de 4 600 € couvre les 3 072 € de gains → seuls les prélèvements sociaux
    const q = await av(page, { init: 10000, mens: 0, duree: 10, rdt: 10, rachat: 1, rtype: 'partiel', rmt: 5000, ran: 0 });
    expect(q.tables[0].tot).toEqual(['Net perçu', '4 472 €']);
    // rachat total en année 3 : rendement net sur 3 ans
    const tot = await av(page, { init: 10000, mens: 0, duree: 10, rdt: 10, rachat: 1, rtype: 'total', ran: 3 });
    expect(tot.tables[0].rows[0]).toEqual(['Capital racheté', '13 310 €']);
    expect(erreurs).toEqual([]);
  });

  test('assurance vie : date de souscription → années civiles et date des 8 ans', async ({ page }) => {
    const erreurs = await ouvrir(page);
    await entrer(page);
    const r = await av(page, { init: 10000, mens: 100, duree: 10, rdt: 4, dsous: '2026-03-15' });
    expect(r.x.slice(0, 2)).toEqual(['2027', '2028']);
    expect(r.h[1]).toBe('Au');
    expect(r.rows[0][1]).toBe('15/03/2027');
    expect(r.notes).toContain('à partir du 15/03/2034');
    expect(erreurs).toEqual([]);
  });

  test('assurance vie : scénarios comparés', async ({ page }) => {
    const erreurs = await ouvrir(page);
    await entrer(page, '#ressources?outil=assurance-vie&init=10000&mens=100&duree=10&rdt=3');
    await page.click('#rsCmpAdd');
    await page.fill('#rs_av_rdt', '5');
    await page.click('#rsCmpAdd');
    const lignes = page.locator('.rs-cmpt tbody tr');
    await expect(lignes).toHaveCount(2);
    await expect(page.locator('.rs-cmpt thead')).toContainText('Capital au terme');
    await expect(lignes.nth(1).locator('td.rs-best')).toHaveCount(3);  // capital, gains, rendement : le scénario à 5 %
    expect(erreurs).toEqual([]);
  });

  test('SCPI : mêmes chiffres que le classeur avec réinvestissement des dividendes (Comète)', async ({ page }) => {
    // Classeur « SCPI » : 20 parts à 250 €, 100 €/mois, 5 %, jouissance 6 mois, dividendes réinvestis.
    const erreurs = await ouvrir(page);
    await entrer(page);
    const r = await page.evaluate(() => {
      const d = RS_SIMS.find(t => t.id === 'scpi');
      const o = d.calc(Object.assign({}, rsVals(d), { prix: 250, parts: 20, mens: 100, rdt: 5, dj: 6, reinv: 1, pr: 100, dr: 40, duree: 20, an0: 2026 }));
      const sp = a => a.map(x => String(x).replace(/\s/g, ' '));
      return { h: o.table.h, l: [0, 1, 4, 9, 19].map(i => sp(o.table.rows[i])), hl: o.table.hl.slice(0, 6) };
    });
    // Année | début | versement mensuel | annuel | capital moyen | fin | loyers année | loyers / mois
    expect(r.l[0].slice(0, 8)).toEqual(['2026', '0 €', '100 €', '1 200 €', '2 675 €', '5 600 €', '134 €', '11 €']);
    expect(r.l[1].slice(0, 8)).toEqual(['2027', '5 600 €', '111 €', '1 334 €', '5 795 €', '6 934 €', '290 €', '24 €']);
    expect(r.l[2].slice(0, 8)).toEqual(['2030', '9 981 €', '136 €', '1 633 €', '10 219 €', '11 614 €', '511 €', '43 €']);
    expect(r.l[3].slice(0, 8)).toEqual(['2035', '18 967 €', '172 €', '2 064 €', '19 268 €', '21 031 €', '963 €', '80 €']);
    expect(r.l[4].slice(0, 8)).toEqual(['2045', '44 694 €', '275 €', '3 300 €', '45 175 €', '47 994 €', '2 259 €', '188 €']);
    expect(r.hl).toEqual([false, false, false, false, true, false]);   // une année sur cinq en évidence
    expect(erreurs).toEqual([]);
  });

  test('export Excel : un vrai .xlsx, montants et pourcentages en nombres, pour chaque simulateur', async ({ page }) => {
    const erreurs = await ouvrir(page);
    await entrer(page, '#ressources?outil=credit-immobilier&mode=mens&mensu=1000&taux=3.5&ass=0.34');
    // chaque simulateur produit un classeur sans erreur
    const feuilles = await page.evaluate(() => RS_SIMS.map(d => { rsVals(d); if (d.custom && !RS_PARC) RS_PARC = [rsBienNeuf(1)]; return [d.id, rsExcelFeuilles(d).map(f => f.nom)]; }));
    feuilles.forEach(([id, noms]) => expect(noms[0], id).toBe('Synthèse'));
    expect(Object.fromEntries(feuilles).credit).toEqual(['Synthèse', 'Comparatif selon la durée', 'Détail année par année', 'Détail mois par mois']);
    // conversion des valeurs affichées
    expect(await page.evaluate(() => [rsXlsCell('189\u00a0051\u00a0€'), rsXlsCell('946,43 €'), rsXlsCell('3,50 %'), rsXlsCell('2026'), rsXlsCell('25 ans'), rsXlsCell('−1 200 €')]))
      .toEqual([{ n: 189051, s: 2 }, { n: 946.43, s: 3 }, { n: 0.035, s: 6 }, { n: 2026, s: 0 }, { t: '25 ans' }, { n: -1200, s: 2 }]);
    const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#rsXlsx')]);
    if (!page.url().startsWith('file:')) expect(dl.suggestedFilename()).toBe('Crédit immobilier.xlsx');
    const f = path.join(require('os').tmpdir(), 'kairos-test.xlsx');
    await dl.saveAs(f);
    const py = require('child_process').spawnSync('python3', ['-c', [
      'import sys, zipfile, xml.dom.minidom as m',
      'z = zipfile.ZipFile(sys.argv[1]); assert z.testzip() is None',
      'for n in z.namelist():',
      '    if n.endswith(".xml") or n.endswith(".rels"): m.parseString(z.read(n))',
      'print(z.read("xl/workbook.xml").decode()); print(z.read("xl/worksheets/sheet1.xml").decode())'].join('\n'), f], { encoding: 'utf8' });
    test.skip(py.error && py.error.code === 'ENOENT', 'python3 absent');
    expect(py.status, py.stderr).toBe(0);
    expect(py.stdout).toContain('name="Détail mois par mois"');
    expect(py.stdout).toContain('<v>189051</v>');                 // capital empruntable : un nombre, pas du texte
    expect(py.stdout).toContain('<v>0.0034</v>');                 // taux d'assurance 0,34 %
    expect(erreurs).toEqual([]);
  });

  test('crédit : comparateur de prêts — ajouter, retirer, rien dans l’adresse ni le stockage', async ({ page }) => {
    const erreurs = await ouvrir(page);
    await entrer(page, '#ressources?outil=credit-immobilier&mode=cap&montant=200000&duree=20&taux=3&ass=0');
    await page.click('#rsCmpAdd');
    await page.fill('#rs_credit_duree', '25');
    await page.click('#rsCmpAdd');
    const lignes = page.locator('.rs-cmpt tbody tr');
    await expect(lignes).toHaveCount(2);
    await expect(lignes.nth(0)).toContainText('1 109,20');
    await expect(lignes.nth(0).locator('td.rs-best')).toHaveCount(1);    // coût total le plus bas : 20 ans
    await expect(lignes.nth(1).locator('td.rs-best')).toHaveCount(1);    // mensualité la plus basse : 25 ans
    await page.click('[data-cmpdel="0"]');
    await expect(lignes).toHaveCount(1);
    expect(await page.evaluate(() => hashFor('res'))).not.toContain('cmp');
    expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain('200');
    // les autres simulateurs n'ont pas de comparateur
    await entrer(page, '#ressources?outil=girardin');
    await expect(page.locator('#rsCmpAdd')).toHaveCount(0);
    expect(erreurs).toEqual([]);
  });
});

test.describe('Ma lignée — tableau de bord, progression, victoires, arbre', () => {
  // Pose une lignée : 101 filleule directe connectée, 102 filleule directe hors Kairos,
  // 103 niveau 2 sous 101, 104 invité non adhérent, 105 adhérent sous l'invité 104.
  async function poserLig(page) {
    return page.evaluate(() => {
      document.getElementById('lock').style.display = 'none';
      document.getElementById('app').style.display = 'grid';
      MOI_ID = 20028; byId.set(20028, { id: 20028, name: 'Moi Test', parrain: 'Aucun' });
      DATA = { adhDates: { '101': vAddDays(todayIso, -350), '102': vAddDays(todayIso, -100), '103': vAddDays(todayIso, -20), '105': vAddDays(todayIso, -5) } };
      ADH.clear(); [101, 102, 103, 105].forEach(i => ADH.add(i));
      A.length = 0; R.length = 0; F.length = 0; E.length = 0;
      A.push({ id: 1, title: 'DM', start: vAddDays(todayIso, -10), guests: [101] },
             { id: 2, title: 'AD', start: vAddDays(todayIso, -90), guests: [102] },
             { id: 3, title: '3JR', start: vAddDays(todayIso, 9), guests: [102] });
      const cour = mmSemCour(), w = n => vAddDays(cour, -7 * n);
      const ligne = (id, n, r1, va) => ({ membre_id: id, semaine: w(n), donnees: { p: { r1 }, av: { r1: 2, r2: 1 }, prod: { va } } });
      LIG = {
        liste: [
          { membre_id: 101, nom: 'Aline', niveau: 1, parrain_id: 20028, connecte: true, participe: true, parcours: { statut: 'ROLE_NEOMAN', etapes: { objectifs_neoman: { n: 3, tot: 12 } } } },
          { membre_id: 102, nom: 'Bea', niveau: 1, parrain_id: 20028, connecte: false, participe: true, parcours: null },
          { membre_id: 103, nom: 'Chloe', niveau: 2, parrain_id: 101, connecte: true, participe: true, parcours: { statut: 'ROLE_NEOMAN', etapes: {} } },
          { membre_id: 104, nom: 'Invite', niveau: 1, parrain_id: 20028, connecte: false, participe: true, parcours: null },
          { membre_id: 105, nom: 'Sous Invite', niveau: 2, parrain_id: 104, connecte: false, participe: true, parcours: null },
        ],
        mm: { 101: [ligne(101, 6, 1, 1000), ligne(101, 1, 2, 5000), ligne(101, 0, 3, 8000)],
              103: [ligne(103, 0, 4, 2000)] },
        moi: [{ semaine: w(1), statut: 'publie', donnees: { p: { r1: 5 } } }, { semaine: w(0), statut: 'brouillon', donnees: { p: { r1: 7 } } }],
        vict: [
          { membre_id: 101, nom: 'Aline', cle: 'trois_jours', jour: vAddDays(todayIso, -2) },
          { membre_id: 20028, nom: 'Moi Test', cle: 'client1', jour: vAddDays(todayIso, -5) },
          { membre_id: 999, nom: 'Hors Lignee', cle: 'hab_mia', jour: vAddDays(todayIso, -8) },
        ],
        bravos: {},
      };
      LIG_SUB = 'tab'; LIG_PORTEE = ''; LIG_TRI = { col: 'relance', dir: 'desc' }; LIG_QUI = 'moi'; LIG_N = 12; LIG_VF = ''; LIG_INV = false;
      document.querySelectorAll('[data-v="lig"]').forEach(x => x.hidden = false);
      window.__booted = true;
      return true;
    });
  }

  test('le tableau ne garde que les adhérents et nomme ce qu’il faut relancer', async ({ page }) => {
    const erreurs = await ouvrir(page);
    await poserLig(page);
    const r = await page.evaluate(() => {
      const l = ligTrier(ligLignes());
      const par = Object.fromEntries(l.map(x => [x.nom, x]));
      LIG_PORTEE = 'directs';
      const directs = ligLignes().map(x => x.nom).sort();
      LIG_PORTEE = '';
      showTab('lig'); buildLig();
      return {
        noms: l.map(x => x.nom),
        aline: { sig: par.Aline.sig.map(s => s[0]), r1: par.Aline.r1, obj: par.Aline.obj, mmCour: par.Aline.mmCour },
        bea: par.Bea.sig.map(s => s[0]),
        chloe: par.Chloe.sig.map(s => s[0]),
        directs,
        lignes: document.querySelectorAll('#ligCorps .lg-tbl tbody tr').length,
        note: document.querySelector('#ligCorps .mm-note').textContent,
      };
    });
    expect(r.noms).not.toContain('Invite');                   // non adhérent : hors tableau
    // 21/10/2026 : d'abord les personnes sur Kairos (la plus à jour en dernier), puis les adhérents qui n'y sont pas
    expect(r.noms).toEqual(['Chloe', 'Aline', 'Bea', 'Sous Invite']);
    expect(r.aline.sig).toEqual(['adh']);                     // adhésion à renouveler sous 30 jours
    expect(r.aline.r1).toBe(5);                               // 2 + 3 sur les 4 dernières semaines
    expect(r.aline.obj).toEqual({ n: 3, tot: 12, att: 0 });
    expect(r.aline.mmCour).toBe(true);
    expect(r.bea).toEqual(['seance', 'kairos']);              // vue il y a 90 jours, pas sur Kairos
    expect(r.chloe).toEqual(['seance']);                      // son mail manager de la semaine est publié
    expect(r.directs).toEqual(['Aline', 'Bea']);
    expect(r.lignes).toBe(4);                                 // 4 personnes (plus d'intertitres depuis le 31/10/2026)
    expect(r.note).toContain('1 membre invité');
    expect(erreurs).toEqual([]);
  });

  test('arbre par défaut : chaque filleul sous son parrain, ordre alphabétique ; un clic sur une colonne trie (31/10/2026)', async ({ page }) => {
    const erreurs = await ouvrir(page);
    await poserLig(page);
    const r = await page.evaluate(() => {
      LIG_TRI = { col: 'arbre', dir: 'asc' };
      showTab('lig'); buildLig();
      const lire = () => [...document.querySelectorAll('#ligCorps .lg-tbl tbody tr')].map(tr =>
        (tr.querySelector('.lg-br') ? '↳' : '') + tr.querySelector('td b').textContent);
      const arbre = lire(), url = tabState('lig').toString();
      document.querySelector('#ligCorps th[data-ligt="nom"]').click();
      const liste = { noms: lire(), tri: LIG_TRI, retour: !!document.querySelector('#ligCorps .lg-arbb') };
      document.querySelector('#ligCorps .lg-arbb').click();
      return { arbre, url, liste, apres: LIG_TRI.col, defaut: (ligApplyState(new URLSearchParams('')), LIG_TRI) };
    });
    // Sous Invite : son parrain (invité, pas sur Kairos) n'est pas affiché → remonte au premier niveau
    expect(r.arbre).toEqual(['Aline', '↳Chloe', 'Bea', 'Sous Invite']);
    expect(r.url).toBe('');
    expect(r.liste.tri).toEqual({ col: 'nom', dir: 'asc' });
    expect(r.liste.noms).toEqual(['Aline', 'Chloe', 'Bea', 'Sous Invite']);   // sur Kairos d'abord
    expect(r.liste.retour).toBe(true);
    expect(r.apres).toBe('arbre');
    expect(r.defaut).toEqual({ col: 'arbre', dir: 'asc' });
    expect(erreurs).toEqual([]);
  });

  test('objectifs : 0/total quand aucun n’est validé, et ceux en attente (31/10/2026)', async ({ page }) => {
    const erreurs = await ouvrir(page);
    await poserLig(page);
    const r = await page.evaluate(() => {
      DATA.cfg = { objectifs: [[10,'neoman','P','a'],[11,'neoman','P','b'],[12,'neoman','P','c'],[30,'beman','P','x'],[31,'beman','P','y'],[40,'beman','M','m']] };
      const c = LIG.liste.find(p => p.membre_id === 103);
      c.parcours = { statut: 'ROLE_NEOMAN', etapes: {}, objectifs: [[10,'att',null],[11,'att',null],[30,'att',null]] };
      const b = { statut: 'ROLE_BEMAN', etapes: { objectifs_neoman: { n: 3, tot: 3, ok: true } }, objectifs: [[10,'ok','2026-10-01']] };
      LIG_TRI = { col: 'arbre', dir: 'asc' }; showTab('lig'); buildLig();
      const tr = [...document.querySelectorAll('#ligCorps .lg-tbl tbody tr')].find(x => x.querySelector('td b').textContent === 'Chloe');
      return { chloe: ligObjectifs(c), beman: ligObjectifs({ parcours: b }), cell: tr.children[3].textContent };
    });
    expect(r.chloe).toEqual({ n: 0, tot: 3, att: 2 });       // 30 est un objectif BEMAN : pas compté
    expect(r.beman).toEqual({ n: 0, tot: 2, att: 0 });       // statut BEMAN : objectifs de promotion BEMAN seulement
    expect(r.cell).toContain('0/3');
    expect(r.cell).toContain('2 en attente');
    expect(erreurs).toEqual([]);
  });

  test('victoires de la lignée : jalons d’équipe sur 3 jours à l’accueil, au mur avec 👏 (31/10/2026)', async ({ page }) => {
    const erreurs = await ouvrir(page);
    await poserLig(page);
    const r = await page.evaluate(() => {
      M.length = 0;
      M.push({ id: 101, name: 'Aline', nn: 'aline' }, { id: 106, name: 'Hors Lignee', nn: 'hors' }, { id: 20028, name: 'Moi Test', nn: 'moi' });
      LIGNEE_IDS = new Set([101, 20028]);
      EXTRA = { 101: { jalons: [[todayIso, 1], [vAddDays(todayIso, -10), 3]] }, 106: { jalons: [[todayIso, 5]] }, 20028: { jalons: [[vAddDays(todayIso, -1), 5]] } };
      LIG.vict = [{ membre_id: 101, nom: 'Aline', cle: 'trois_jours', jour: vAddDays(todayIso, -2) }, { membre_id: 101, nom: 'Aline', cle: 'udp', jour: vAddDays(todayIso, -5) }];
      buildVictAccueil();
      const el = document.getElementById('homeVict');
      const acc = [...el.querySelectorAll('.lg-vt')].map(x => x.textContent.replace(/\s+/g, ' ').trim());
      const btn = el.querySelector('[data-ligb]').dataset.ligb;
      LIG_SUB = 'vic'; LIG_VF = ''; showTab('lig'); buildLig();
      const mur = [...document.querySelectorAll('#ligCorps .lg-v.jal .lg-vt')].map(x => x.textContent.replace(/\s+/g, ' ').trim());
      const semaine = !!document.getElementById('homeJalons');
      return { cache: el.hidden, acc, btn, mur, semaine };
    });
    expect(r.cache).toBe(false);
    // 3 derniers jours seulement, toute la lignée (pas « Hors Lignee »), jalons d'abord le même jour
    expect(r.acc).toEqual([
      'Aline accueille le premier adhérent de son équipe !aujourd’hui',
      'L’équipe de Moi Test passe à 5 adhérents !hier',
      expect.stringContaining('Aline a validé'),
    ]);
    expect(r.btn).toContain('101:equipe_1:');
    expect(r.mur.length).toBe(3);                       // le mur garde aussi le jalon d'il y a 10 jours
    expect(r.semaine).toBe(false);                      // plus de jalons dans « 7 prochains jours »
    expect(erreurs).toEqual([]);
  });

  test('la progression range les R1 sur la semaine où ils ont eu lieu et somme la lignée', async ({ page }) => {
    const erreurs = await ouvrir(page);
    await poserLig(page);
    const r = await page.evaluate(() => {
      const cour = mmSemCour(), w = n => vAddDays(cour, -7 * n);
      const r1 = LIG_METRIQUES.find(m => m.k === 'r1'), va = LIG_METRIQUES.find(m => m.k === 'va');
      const moi = ligSerie(r1, 'moi', 12), lig = ligSerie(r1, 'lignee', 12), vaL = ligSerie(va, 'lignee', 12);
      const at = (s, x) => (s.find(p => p.s === x) || {}).v;
      LIG_SUB = 'prog'; LIG_QUI = 'lignee'; buildLig();
      return {
        finMoi: moi[moi.length - 1].s === w(1),
        moiW1: at(moi, w(1)), moiW2: at(moi, w(2)),
        ligW1: at(lig, w(1)), ligW2: at(lig, w(2)),
        vaCour: at(vaL, w(0)),
        cartes: document.querySelectorAll('#ligCorps .lg-carte').length,
        courbes: document.querySelectorAll('#ligCorps .lg-svg').length,
      };
    });
    expect(r.finMoi).toBe(true);        // la série des flux s'arrête à la semaine dernière
    expect(r.moiW1).toBe(7);            // mon brouillon de la semaine en cours compte pour la semaine écoulée
    expect(r.moiW2).toBe(5);
    expect(r.ligW1).toBe(3 + 4);        // Aline + Chloé, publiés cette semaine
    expect(r.ligW2).toBe(2);
    expect(r.vaCour).toBe(8000 + 2000);
    expect(r.cartes).toBe(5);
    expect(r.courbes).toBe(5);
    expect(erreurs).toEqual([]);
  });

  test('le mur des victoires se filtre sur ma lignée et on ne s’applaudit pas soi-même', async ({ page }) => {
    const erreurs = await ouvrir(page);
    await poserLig(page);
    const r = await page.evaluate(() => {
      LIG_SUB = 'vic'; buildLig();
      const tous = [...document.querySelectorAll('#ligCorps .lg-v')].map(x => x.textContent);
      const boutons = document.querySelectorAll('#ligCorps button[data-ligb]').length;
      LIG_VF = 'lignee'; buildLig();
      const miens = [...document.querySelectorAll('#ligCorps .lg-v')].map(x => x.textContent);
      return { tous, boutons, miens, url: tabState('lig').toString() };
    });
    expect(r.tous.length).toBe(3);
    expect(r.tous[0]).toContain('3 Jours de la Réussite');
    expect(r.tous.join(' ')).toContain('premier client');
    expect(r.tous.join(' ')).toContain('habilitation MIA');
    expect(r.boutons).toBe(2);                 // pas de bouton sur ma propre victoire
    expect(r.miens.join(' ')).not.toContain('Hors Lignee');
    expect(r.miens.length).toBe(2);
    expect(r.url).toBe('s=victoires&f=ma-lignee');
    expect(erreurs).toEqual([]);
  });

  test('l’arbre cache les invités, sauf ceux qui ont un adhérent en dessous', async ({ page }) => {
    const erreurs = await ouvrir(page);
    await poserLig(page);
    const r = await page.evaluate(() => {
      LIG_SUB = 'arb'; buildLig();
      const noms = () => [...document.querySelectorAll('#ligCorps .lg-an')].map(x => x.textContent);
      const sans = noms();
      const cb = document.getElementById('ligInv'); cb.checked = true; cb.dispatchEvent(new Event('change', { bubbles: true }));
      return { sans, avec: noms(), tete: document.querySelector('#ligCorps .mm-sub').textContent };
    });
    expect(r.sans).toEqual(['Moi Test', 'Aline', 'Chloe', 'Bea', 'Invite', 'Sous Invite']);
    expect(r.tete).toContain('4 adhérents sous toi');
    expect(r.avec.length).toBe(6);
    expect(erreurs).toEqual([]);
  });

  test('l’adresse garde le sous-onglet et les réglages, dans les deux sens', async ({ page }) => {
    await ouvrir(page);
    await poserLig(page);
    const r = await page.evaluate(() => {
      ligApplyState(new URLSearchParams('s=progression&qui=lignee&n=26'));
      const a = { sub: LIG_SUB, qui: LIG_QUI, n: LIG_N, url: tabState('lig').toString() };
      ligApplyState(new URLSearchParams('portee=directs&tri=nom.asc'));
      const b = { sub: LIG_SUB, portee: LIG_PORTEE, tri: LIG_TRI, url: tabState('lig').toString() };
      return { a, b, slug: hashFor('lig') };
    });
    expect(r.a).toEqual({ sub: 'prog', qui: 'lignee', n: 26, url: 's=progression&qui=lignee&n=26' });
    expect(r.b.sub).toBe('tab');
    expect(r.b.tri).toEqual({ col: 'nom', dir: 'asc' });
    expect(r.b.url).toBe('portee=directs&tri=nom.asc');
    expect(r.slug.startsWith('#ma-lignee')).toBe(true);
  });
});

test.describe('Navigation — le logo mène à l’accueil', () => {
  test('plus d’entrée « Accueil » dans le menu, le logo et KAIROS ramènent à l’accueil', async ({ page }) => {
    const erreurs = await ouvrir(page);
    await page.evaluate(() => {
      document.getElementById('lock').style.display = 'none';
      document.getElementById('app').style.display = 'grid';
      window.__booted = true;
      showTab('cat'); curTab = 'cat';
    });
    const r = await page.evaluate(() => ({
      entrees: [...document.querySelectorAll('#side .side-nav [data-v]')].map(b => b.dataset.v),
      groupes: [...document.querySelectorAll('#side .grp')].map(g => g.textContent),
    }));
    expect(r.entrees).not.toContain('home');
    expect(r.groupes).toEqual(['Mon espace', 'Forman', 'S\'informer & outils']);
    await page.click('#side .go-home');
    expect(await page.evaluate(() => document.getElementById('v-home').classList.contains('on'))).toBe(true);
    expect(page.url()).toContain('#accueil');
    await page.evaluate(() => { showTab('cat'); curTab = 'cat'; });
    await page.setViewportSize({ width: 420, height: 800 });
    await page.click('header.top .go-home');
    expect(await page.evaluate(() => document.getElementById('v-home').classList.contains('on'))).toBe(true);
    expect(erreurs).toEqual([]);
  });
});

test.describe('Parcours — compte tout juste rattaché', () => {
  test('la progression provisoire coche DM, AD et 3 Jours (régression du 15/09/2026)', async ({ page }) => {
    const erreurs = await ouvrir(page);
    const r = await page.evaluate(() => {
      // Ce que la base pose au rattachement (parcours_provisoire) : des dates, aucun drapeau ok,
      // aucun statut, aucun objectif. Avant le correctif, il n'y avait tout simplement pas de ligne.
      PARCOURS = { provisoire: true, statut: null, formations_mois: [], etapes: {
        dm: { d: '2026-05-03', f: '2026-09-26', src: 'reseau' },
        ad: { d: '2026-05-16', f: null, src: 'reseau' },
        trois_jours: { d: '2026-05-28', f: null, src: 'reseau' },
        adhesion: { d: '2026-05-31', f: null, src: 'adhesion' },
      } };
      return {
        dm: caseCochee('x', 'Participer à une Découverte Métier'),
        ad: caseCochee('x', 'Suivre l’Atelier Démarrage'),
        tj: caseCochee('x', 'Participer aux 3 Jours de la Réussite'),
        adh: caseCochee('x', 'Régler son adhésion'),
        obj: caseCochee('x', 'Valider ses objectifs NEOMAN'),
        mention: autoMention('objectifs_neoman'),
      };
    });
    expect(r).toMatchObject({ dm: true, ad: true, tj: true, adh: true, obj: false });
    expect(r.mention).toContain('prochain passage');
    expect(erreurs).toEqual([]);
  });
});

test.describe('Accès selon le statut — toutes les listes', () => {
  test('un compte sans progression complète applique le statut de l’annuaire (régression du 15/09/2026)', async ({ page }) => {
    const erreurs = await ouvrir(page);
    const r = await page.evaluate(() => {
      document.getElementById('lock').style.display = 'none';
      document.getElementById('app').style.display = 'grid';
      window.__booted = true;
      MOI_ID = 20521;
      // jeu d'essai pessimiste : la progression provisoire n'a PAS de statut
      PARCOURS = { provisoire: true, statut: null, etapes: {} };
      const avant = monStatut();
      DATA = Object.assign({}, DATA || {}, { statuts: { '20521': 'NEOMAN' } });
      const futur = vAddDays(todayIso, 5);
      const s = (id, pub) => ({ id, title: 'Séance ' + id, start: futur, end: futur, lieu: 'Visio', pilotes: '', hor: '',
                               guests: [], wait: [], pub, max: 20, total: 1, k: 'r', url: '#' });
      const liste = [s(1, ''), s(2, 'NEOMAN'), s(3, 'ADMAN')];
      buildSimple('reu', liste, id => '#' + id, 'réunion');
      const sans = document.querySelectorAll('#reuList .ev').length;
      const lbl = !document.getElementById('reuHorsLbl').hidden;
      const cb = document.getElementById('reuHors'); cb.checked = true; cb.dispatchEvent(new Event('change'));
      const avec = document.querySelectorAll('#reuList .ev').length;
      const grise = document.querySelectorAll('#reuList .ev.hors').length;
      return { avant, apres: monStatut(), sans, lbl, avec, grise,
               adman: accessible(s(9, 'ADMAN')), neo: accessible(s(9, 'NEOMAN')) };
    });
    expect(r.avant).toBe('');            // sans le repli, statut inconnu = tout visible
    expect(r.apres).toBe('NEOMAN');
    expect(r.sans).toBe(2);              // la séance ADMAN est masquée par défaut
    expect(r.lbl).toBe(true);            // la case « non accessibles » apparaît
    expect(r.avec).toBe(3);
    expect(r.grise).toBe(1);             // et la séance réservée s'affiche grisée
    expect(r.adman).toBe(false);
    expect(r.neo).toBe(true);
    expect(erreurs).toEqual([]);
  });

  test('chaque liste de séances a sa case « non accessibles »', async ({ page }) => {
    await ouvrir(page);
    const ids = await page.evaluate(() => ['cat', 'pd', 'reu', 'for', 'evt'].map(p => !!document.getElementById(p + 'Hors')));
    expect(ids).toEqual([true, true, true, true, true]);
  });
});

test.describe('Menu Admin', () => {
  // Jeu d'essai pessimiste : le serveur répond à membres_connectes() SANS erreur pour un membre
  // simple (liste vide) — c'est ce qui affichait le menu Admin à tout le monde (régression du 15/09/2026).
  async function avecRole(page, admin) {
    return page.evaluate(async (admin) => {
      document.getElementById('lock').style.display = 'none';
      document.getElementById('app').style.display = 'grid';
      window.__booted = true;
      SBUSER = { id: 'u1', email: 'membre@test.invalid' };
      SB = { rpc: async (nom) => nom === 'est_admin' ? { data: admin, error: null }
                                                     : { data: [], error: null },
             from: () => ({ select() { return this; }, order() { return this; }, eq() { return this; },
                            in() { return this; }, gte() { return this; }, limit() { return this; },
                            then(r) { return Promise.resolve({ data: [], error: null }).then(r); } }) };
      try { await buildMembres(); } catch (e) {}
      return !document.querySelector('nav.tabs [data-v="admin"]').hidden;
    }, admin);
  }
  test('un membre simple ne voit pas le menu Admin', async ({ page }) => {
    await ouvrir(page);
    expect(await avecRole(page, false)).toBe(false);
  });
  test('un administrateur le voit', async ({ page }) => {
    await ouvrir(page);
    expect(await avecRole(page, true)).toBe(true);
  });

  // Dernier accès (27/09/2026) : la session reste ouverte des semaines, « Dernière connexion »
  // (last_sign_in_at) ne disait donc pas qui revient. Jeu d'essai pessimiste : une personne
  // connectée il y a 5 jours mais venue il y a 2 heures, une autre sans aucune visite relevée.
  test('la liste des membres montre le dernier accès et les jours actifs', async ({ page }) => {
    const erreurs = await ouvrir(page);
    const r = await page.evaluate(async () => {
      document.getElementById('lock').style.display = 'none';
      document.getElementById('app').style.display = 'grid';
      window.__booted = true;
      const il = h => new Date(Date.now() - h * 3600000).toISOString();
      SBUSER = { id: 'u1', email: 'a@test.invalid' };
      const rows = [
        { email: 'a@test.invalid', nom: 'Alice', derniere: il(5 * 24), creation: il(20 * 24), est_admin: true,
          dernier_acces: il(2), jours_actifs_30: 9, jours_actifs: 11 },
        { email: 'b@test.invalid', nom: 'Bruno', derniere: il(20 * 24), creation: il(20 * 24), est_admin: false,
          modifiable: true, dernier_acces: null, jours_actifs_30: 0, jours_actifs: 0 },
      ];
      SB = { rpc: async (nom) => nom === 'est_admin' ? { data: true, error: null }
                                : nom === 'membres_connectes' ? { data: rows, error: null } : { data: null, error: null },
             from: () => ({ select() { return this; }, order() { return this; }, eq() { return this; },
                            in() { return this; }, gte() { return this; }, limit() { return this; },
                            then(r) { return Promise.resolve({ data: [], error: null }).then(r); } }) };
      await buildMembres();
      const th = [...document.querySelectorAll('#mbrTbl thead th')].map(t => t.textContent);
      const l = [...document.querySelectorAll('#mbrBody tr')].map(tr => [...tr.children].map(td => td.textContent));
      return { th, l, froid: !!document.querySelector('#mbrBody tr:nth-child(2) .mbr-act.froid'),
               note: document.getElementById('mbrNote').textContent };
    });
    expect(r.th).toEqual(['Personne', 'Rôle', 'Dernier accès', 'Dernière connexion', 'Premier accès', 'Accès']);
    expect(r.l[0][2]).toMatch(/^aujourd'hui à|^hier à/);        // venue il y a 2 h, pas « il y a 5 jours »
    expect(r.l[0][2]).toContain('9 jours actifs sur 30 j');
    expect(r.l[0][3]).toContain('il y a 5 jours');
    expect(r.l[1][2]).toContain('aucun jour actif sur 30 j');   // à défaut : la date d'identification
    expect(r.froid).toBe(true);
    expect(r.note).toContain('sur 7 jours : 1');
    expect(erreurs).toEqual([]);
  });

  test('le portail signale sa présence au plus une fois par 5 minutes', async ({ page }) => {
    await ouvrir(page);
    const r = await page.evaluate(async () => {
      const appels = [];
      SBUSER = { id: 'u1', email: 'a@test.invalid' };
      SB = { rpc: async (nom) => { appels.push(nom); return { data: null, error: null }; } };
      ACT_T = 0;
      const a = signalerActivite(), b = signalerActivite();
      ACT_T = Date.now() - ACT_PAS - 1;
      const c = signalerActivite();
      SBUSER = null; ACT_T = 0;
      const d = signalerActivite();
      return { a, b, c, d, appels };
    });
    expect([r.a, r.b, r.c, r.d]).toEqual([true, false, true, false]);
    expect(r.appels).toEqual(['signaler_activite', 'signaler_activite']);
  });
});

/* ------------------------------------------------------------------ */
test.describe('Semaines ISO, jours fériés, vacances scolaires', () => {
  // Les helpers sont purs : on les vérifie sur des dates connues (jamais sur « aujourd'hui »),
  // puis on rend les vraies listes avec des séances posées sur une semaine de vacances / un férié.
  const preparer = page => page.evaluate(() => {
    document.getElementById('lock').style.display = 'none';
    document.getElementById('app').style.display = 'grid';
    window.__booted = true;
    MOI_ID = 20028; PARCOURS = { statut: 'ROLE_XMAN', etapes: {} };
  });

  test('le numéro de semaine ISO : S53 fin 2026, S1 le 4 janvier 2027, S1 le 1er janvier 2024', async ({ page }) => {
    const erreurs = await ouvrir(page);
    const r = await page.evaluate(() => ({
      s31dec26: noSemaine('2026-12-31'), s1jan27: noSemaine('2027-01-01'), s4jan27: noSemaine('2027-01-04'),
      s1jan24: noSemaine('2024-01-01'), s17sep26: noSemaine('2026-09-17'), s28dec26: noSemaine('2026-12-28'),
      lundi: lundiDe('2026-09-20'), dimancheLundi: lundiDe('2026-09-21'), mm: mmNo('2026-09-17'),
      bornes: semaineBornes('2026-09-21'), bornesMois: semaineBornes('2026-09-28'), bornesAn: semaineBornes('2026-12-28'),
    }));
    expect(r.s31dec26).toBe(53);           // 2026 compte 53 semaines (le 1er janvier 2026 est un jeudi)
    expect(r.s1jan27).toBe(53);            // le 1er janvier 2027 (vendredi) appartient encore à S53 de 2026
    expect(r.s4jan27).toBe(1);
    expect(r.s1jan24).toBe(1);
    expect(r.s17sep26).toBe(38);
    expect(r.s28dec26).toBe(53);
    expect(r.lundi).toBe('2026-09-14');    // dimanche 20 → lundi 14
    expect(r.dimancheLundi).toBe('2026-09-21');
    expect(r.mm, 'le Mail Manager utilise le même helper').toBe(38);
    expect(r.bornes).toBe('21 → 27 sept.');
    expect(r.bornesMois).toBe('28 sept. → 4 oct.');
    expect(r.bornesAn).toBe('28 déc. → 3 janv. 2027');
    expect(erreurs).toEqual([]);
  });

  test('les fériés se calculent, Pâques compris, et le 15 août ne heurte pas l’audit', async ({ page }) => {
    await ouvrir(page);
    const r = await page.evaluate(() => ({
      paques27: estFerie('2027-03-29'), asc27: estFerie('2027-05-06'), pent27: estFerie('2027-05-17'),
      paques26: estFerie('2026-04-06'), asc26: estFerie('2026-05-14'), pent26: estFerie('2026-05-25'),
      paques28: estFerie('2028-04-17'),
      fixes: ['2026-01-01', '2026-05-01', '2026-05-08', '2026-07-14', '2026-08-15', '2026-11-01', '2026-11-11', '2026-12-25'].map(estFerie),
      ordinaire: estFerie('2026-09-17'), vide: estFerie(''), nul: estFerie(null),
      nb2026: Object.keys(feriesAnnee(2026)).length,
      multi: ferieDans({ start: '2026-10-30', end: '2026-11-02' }),
      hors: ferieDans({ start: '2026-11-02', end: '2026-11-04' }),
    }));
    expect(r.paques27).toBe('Lundi de Pâques');     // Pâques 2027 = 28 mars
    expect(r.asc27).toBe('Ascension');
    expect(r.pent27).toBe('Lundi de Pentecôte');
    expect(r.paques26).toBe('Lundi de Pâques');     // Pâques 2026 = 5 avril
    expect(r.asc26).toBe('Ascension');
    expect(r.pent26).toBe('Lundi de Pentecôte');
    expect(r.paques28).toBe('Lundi de Pâques');     // Pâques 2028 = 16 avril
    expect(r.fixes.every(Boolean)).toBe(true);
    expect(r.fixes[4].toLowerCase()).not.toContain('asso');   // l'audit refuse cette sous-chaîne
    expect(r.ordinaire).toBeNull(); expect(r.vide).toBeNull(); expect(r.nul).toBeNull();
    expect(r.nb2026).toBe(11);
    expect(r.multi).toEqual({ iso: '2026-11-01', nom: 'Toussaint' });   // séance à cheval sur le 1er novembre
    expect(r.hors).toBeNull();
  });

  test('les vacances viennent du payload quand il en a, sinon de la table de repli, selon la zone', async ({ page }) => {
    await ouvrir(page);
    const r = await page.evaluate(() => {
      const out = {};
      CAL_CFG = null; ZONE_CHOISIE = null;
      out.defaut = zoneScolaire();
      out.repliB = vacancesDe('2026-10-20');                       // Toussaint, toutes zones
      out.hiverB = vacancesDe('2027-02-22');                       // hiver zone B : 20 févr. → 7 mars
      out.hiverA = vacancesDe('2027-02-22', 'A');                  // zone A : 13 → 28 févr.
      out.hiverC = vacancesDe('2027-02-22', 'C');                  // zone C : 6 → 21 févr. → rien le 22
      out.entre = vacancesEntre('2026-10-12', '2026-10-18').map(v => v.nom);   // la semaine qui contient le 17
      out.aucune = vacancesEntre('2026-09-14', '2026-09-20');
      // le payload prend le pas sur la table de repli, y compris avec des dates inventées
      CAL_CFG = { zones: { A: [], B: [{ nom: 'Vacances de test', du: '2026-09-14', au: '2026-09-20' }], C: [] } };
      out.payload = vacancesDe('2026-09-16');
      out.payloadA = vacancesDe('2026-09-16', 'A');                // zone A vide dans le payload → repli
      // zone choisie
      ZONE_CHOISIE = 'C'; out.choisie = zoneScolaire(); out.choisieVac = vacancesDe('2026-09-16');
      CAL_CFG = null; ZONE_CHOISIE = null;
      return out;
    });
    expect(r.defaut).toBe('B');
    expect(r.repliB).toMatchObject({ nom: 'Vacances de la Toussaint', du: '2026-10-17', au: '2026-11-01', zone: 'B' });
    expect(r.hiverB).toMatchObject({ nom: "Vacances d'Hiver", du: '2027-02-20', au: '2027-03-07' });
    expect(r.hiverA).toMatchObject({ du: '2027-02-13', au: '2027-02-28', zone: 'A' });
    expect(r.hiverC).toBeNull();
    expect(r.entre).toEqual(['Vacances de la Toussaint']);
    expect(r.aucune).toEqual([]);
    expect(r.payload).toMatchObject({ nom: 'Vacances de test', zone: 'B' });
    expect(r.payloadA).toBeNull();
    expect(r.choisie).toBe('C');
    expect(r.choisieVac).toBeNull();
  });

  test('les listes annoncent la semaine, les vacances et le férié ; le Parcours aussi', async ({ page }) => {
    const erreurs = await ouvrir(page);
    await preparer(page);
    const r = await page.evaluate(() => {
      ZONE_CHOISIE = null; CAL_CFG = null;
      const s = (id, start, end) => ({ id, title: 'Séance ' + id, start, end: end || start, lieu: 'Visio', pilotes: '', hor: '09:00',
                                       guests: [], wait: [], pub: '', max: 20, total: 1, k: 'r', url: '#', th: '' });
      // réunions : une en semaine ordinaire (S38), deux pendant la Toussaint (S43), une un férié (11 novembre, S46)
      const liste = [s(1, '2026-09-16'), s(2, '2026-10-20'), s(3, '2026-10-22'), s(4, '2026-11-11')];
      document.getElementById('reuPast').checked = true;
      buildSimple('reu', liste, id => '#' + id, 'réunion');
      const heads = [...document.querySelectorAll('#reuList .wk-h')];
      const out = {
        nbCartes: document.querySelectorAll('#reuList .ev').length,
        nbSemaines: heads.length,
        semaines: heads.map(h => h.querySelector('.wk-n').textContent),
        vac: heads.map(h => h.classList.contains('vac')),
        tagsVac: heads.map(h => [...h.querySelectorAll('.wk-tag.vac')].map(t => t.textContent.trim())),
        tagsFer: heads.map(h => [...h.querySelectorAll('.wk-tag.fer')].map(t => t.textContent.trim())),
        badgesFerie: [...document.querySelectorAll('#reuList .ev .xtra.ferie')].map(b => b.textContent),
        ordre: [...document.querySelectorAll('#reuList .month-h, #reuList .wk-h, #reuList .ev')].map(e => e.className.split(' ')[0]),
      };
      // Parcours Découverte : mêmes dates, groupé par jour
      A.length = 0;
      [s(11, '2026-10-20'), s(12, '2026-10-22'), s(13, '2026-11-11')].forEach(x => A.push(Object.assign(x, { th: 'PARCOURS DECOUVERTE', thRaw: 'PARCOURS DECOUVERTE', k: 'a' })));
      document.getElementById('pdPast').checked = true;
      buildPd();
      out.pdSemaines = [...document.querySelectorAll('#pdList .wk-h.wk-sep .wk-n')].map(e => e.textContent);
      out.pdJours = document.querySelectorAll('#pdList .day').length;
      out.pdFerie = [...document.querySelectorAll('#pdList .day-h.ferie .wk-tag.fer')].map(e => e.textContent);
      out.pdVac = document.querySelectorAll('#pdList .wk-h.vac').length;
      return out;
    });
    expect(r.nbCartes).toBe(4);
    expect(r.nbSemaines).toBe(3);
    expect(r.semaines).toEqual(['S38', 'S43', 'S46']);
    expect(r.vac).toEqual([false, true, false]);
    expect(r.tagsVac[1]).toEqual(['Vacances de la Toussaint zone B']);
    expect(r.tagsFer[2]).toEqual(['mer. 11 · Armistice 1918']);
    expect(r.badgesFerie).toEqual(['Férié · Armistice 1918']);
    // mois → semaine → cartes, la semaine n'est écrite qu'une fois pour ses deux séances
    expect(r.ordre).toEqual(['month-h', 'wk-h', 'ev', 'month-h', 'wk-h', 'ev', 'ev', 'month-h', 'wk-h', 'ev']);
    expect(r.pdSemaines).toEqual(['S43', 'S46']);
    expect(r.pdJours).toBe(3);
    expect(r.pdFerie).toEqual(['Férié · Armistice 1918']);
    expect(r.pdVac).toBe(1);
    expect(erreurs).toEqual([]);
  });

  test('le calendrier mensuel a sa gouttière de semaines et marque fériés et vacances', async ({ page }) => {
    const erreurs = await ouvrir(page);
    await preparer(page);
    const r = await page.evaluate(() => {
      ZONE_CHOISIE = null; CAL_CFG = null;
      window.__reuRows = [];
      document.querySelectorAll('section.view').forEach(v => v.classList.remove('on'));
      document.getElementById('v-reu').classList.add('on');
      const wrap = document.getElementById('reuCalWrap');
      document.getElementById('reuList').hidden = true; wrap.hidden = false;
      CALST.reu = { mode: 'cal', month: '2026-11' };
      drawCal('reu');
      const gout = [...wrap.querySelectorAll('.cal-wk')].map(e => e.textContent);
      const cols = getComputedStyle(wrap.querySelector('.cal-grid')).gridTemplateColumns.split(' ').length;
      const ferie = [...wrap.querySelectorAll('.cal-day.ferie')].map(e => e.querySelector('.cal-date').textContent + e.querySelector('.cal-fer').textContent);
      const vac = [...wrap.querySelectorAll('.cal-day.vac')].map(e => +e.querySelector('.cal-date').textContent);
      const leg = wrap.querySelector('.cal-leg').textContent;
      CALST.reu.month = '2027-05'; drawCal('reu');
      const mai = [...wrap.querySelectorAll('.cal-day.ferie .cal-fer')].map(e => e.textContent);
      CALST.reu = { mode: 'list', month: null };
      document.getElementById('reuList').hidden = false; wrap.hidden = true;
      return { gout, cols, ferie, vac, leg, mai };
    });
    // novembre 2026 commence un dimanche : six lignes, de la S44 (lundi 26 octobre) à la S49 (lundi 30)
    expect(r.gout).toEqual(['S44', 'S45', 'S46', 'S47', 'S48', 'S49']);
    expect(r.cols).toBe(8);
    expect(r.ferie).toEqual(['1Toussaint', '11Armistice 1918']);
    expect(r.vac).toEqual([1]);                          // seul le 1er novembre est encore en vacances (zone B)
    expect(r.leg).toContain('Vacances scolaires');
    expect(r.leg).toContain('zone B');
    expect(r.leg).toContain('Jour férié');
    expect(r.mai).toEqual(['Fête du Travail', 'Ascension', 'Victoire 1945', 'Lundi de Pentecôte']);   // 2027 : Ascension le 6 mai, avant le 8
    expect(erreurs).toEqual([]);
  });

  // 27/10/2026 : cliquer sur « zone B » n'ouvre que le choix de la zone — plus l'adresse ni la synchro.
  test('le clic sur la zone scolaire n’ouvre que le choix de la zone', async ({ page }) => {
    const erreurs = await ouvrir(page);
    await preparer(page);
    const r = await page.evaluate(() => {
      SBUSER = { email: 'moi@exemple.fr' }; accMaj();
      document.body.insertAdjacentHTML('beforeend', zoneHtml('B'));
      document.querySelector('.wk-zone[data-zone-open]').click();
      const vis = id => { const e = document.getElementById(id); return !!e && e.offsetParent !== null; };
      const avant = { zone: vis('accZone'), compte: vis('accOut'), connexion: vis('accIn'), ouvert: document.getElementById('acc').classList.contains('on') };
      document.querySelector('#accZone [data-z="A"]').click();
      return { avant, zone: zoneScolaire() };
    });
    await page.waitForTimeout(300);
    const ferme = await page.evaluate(() => !document.getElementById('acc').classList.contains('on'));
    expect(r.avant).toEqual({ zone: true, compte: false, connexion: false, ouvert: true });
    expect(r.zone).toBe('A');
    expect(ferme, 'la fenêtre se ferme une fois la zone choisie').toBe(true);
    expect(erreurs).toEqual([]);
  });

  test('Mon profil : adresse, zone, thème, installation et statut FORMAN', async ({ page }) => {
    const erreurs = await ouvrir(page);
    await preparer(page);
    const r = await page.evaluate(() => {
      SBUSER = { email: 'moi@exemple.fr' }; MOI_ID = 20028; BASE = 'https://reseau.test/#/auth/';
      ZONE_CHOISIE = null; CAL_CFG = null;
      document.getElementById('lock').style.display = 'none';
      document.getElementById('app').style.display = 'grid';
      showTab('profil'); curTab = 'profil';
      const v = document.getElementById('v-profil');
      const txt = v.textContent;
      const lien = [...v.querySelectorAll('a')].map(a => a.href);
      // menu : Mon profil juste au-dessus de Déconnexion ; plus de Thème ni d'Installer dans le menu
      const bas = [...document.querySelectorAll('#side .side-bas > :is(a,button)')].filter(b => b.id !== 'sideToggle').map(b => b.dataset.v || b.id);
      const zoneOn = () => [...v.querySelectorAll('.pf-zones [data-z].on')].map(b => b.dataset.z);
      const z0 = zoneOn();
      v.querySelector('.pf-zones [data-z="C"]').click();
      const z1 = zoneOn();
      v.querySelector('.pf-theme [data-th="dark"]').click();
      const theme = document.documentElement.getAttribute('data-theme');
      const thOn = [...v.querySelectorAll('.pf-theme [data-th].on')].map(b => b.dataset.th);
      v.querySelector('.pf-theme [data-th="light"]').click();
      const slug = TAB_SLUG.profil;
      return { txt, lien, bas, z0, z1, theme, thOn, slug, visible: v.classList.contains('on'),
               themeBtn: !!document.getElementById('themeBtn'), installBtn: !!document.getElementById('installBtn'),
               inst: !!v.querySelector('#pfInstall').textContent.trim() };
    });
    expect(r.visible).toBe(true);
    expect(r.slug).toBe('mon-profil');
    expect(r.txt).toContain('moi@exemple.fr');
    expect(r.txt).toContain('Mon statut FORMAN');
    expect(r.lien).toContain('https://reseau.test/#/auth/adherents/profil/goals/20028');
    expect(r.bas.slice(-2), 'Mon profil juste au-dessus de Déconnexion').toEqual(['profil', 'lockBtn']);
    expect(r.themeBtn || r.installBtn, 'thème et installation ont quitté le menu').toBe(false);
    expect(r.z0).toEqual(['B']);
    expect(r.z1).toEqual(['C']);
    expect(r.theme).toBe('dark');
    expect(r.thOn).toEqual(['dark']);
    expect(r.inst, 'la ligne Application dit toujours quelque chose').toBe(true);
    expect(erreurs).toEqual([]);
  });

  test('changer de zone dans Mon compte redessine les listes et part dans la synchronisation', async ({ page }) => {
    const erreurs = await ouvrir(page);
    await preparer(page);
    const r = await page.evaluate(() => {
      ZONE_CHOISIE = null; CAL_CFG = null;
      const s = (id, start) => ({ id, title: 'Séance ' + id, start, end: start, lieu: 'Visio', pilotes: '', hor: '',
                                  guests: [], wait: [], pub: '', max: 0, total: 0, k: 'r', url: '#' });
      document.getElementById('reuPast').checked = true;
      buildSimple('reu', [s(1, '2027-02-24')], id => '#' + id, 'réunion');   // hiver : B en vacances, C non
      const avant = document.querySelectorAll('#reuList .wk-h.vac').length;
      accOuvrir('zone');
      const boutons = [...document.querySelectorAll('#accZone [data-z]')].map(b => b.dataset.z + (b.classList.contains('on') ? '*' : ''));
      document.querySelector('#accZone [data-z="C"]').click();
      const apres = document.querySelectorAll('#reuList .wk-h.vac').length;
      const memo = localStorage.getItem('kairos_zone');
      const etat = etatLocal().zone;
      const surBouton = [...document.querySelectorAll('#accZone [data-z]')].filter(b => b.classList.contains('on')).map(b => b.dataset.z);
      accFermer();
      // la zone d'un autre appareil n'écrase pas un choix local ; elle est reprise quand il n'y en a pas
      ZONE_CHOISIE = null; localStorage.removeItem('kairos_zone');
      return { avant, boutons, apres, memo, etat, surBouton };
    });
    expect(r.avant).toBe(1);
    expect(r.boutons).toEqual(['A', 'B*', 'C']);
    expect(r.apres).toBe(0);
    expect(r.memo).toBe('C');
    expect(r.etat).toBe('C');
    expect(r.surBouton).toEqual(['C']);
    expect(erreurs).toEqual([]);
  });

  test('l’accueil : la semaine dans la date, un férié et le début des vacances dans les 7 jours', async ({ page }) => {
    const erreurs = await ouvrir(page);
    await preparer(page);
    const r = await page.evaluate(() => {
      ZONE_CHOISIE = null;
      // payload de test : des vacances qui commencent demain, dans la zone par défaut
      const demain = ajouterJours(todayIso, 1);
      CAL_CFG = { zones: { A: [], B: [{ nom: 'Vacances de test', du: demain, au: ajouterJours(demain, 15) }], C: [] } };
      buildWeek();
      const el = document.getElementById('homeWeek');
      const out = {
        s: document.getElementById('homeWeekS').textContent,
        vac: [...el.querySelectorAll('.wit.vac .wt')].map(e => e.textContent.replace(/\s+/g, ' ').trim()),
        fer: el.querySelectorAll('.wit.fer').length,
        feriesAttendus: (() => { let n = 0; for (let i = 0; i <= 7; i++) if (estFerie(ajouterJours(todayIso, i))) n++; return n; })(),
      };
      CAL_CFG = null;
      return out;
    });
    expect(r.s).toMatch(/^S\d{1,2}( → S\d{1,2})?$/);
    expect(r.vac).toEqual(['Début des vacances scolaires Vacances de test · zone B']);
    expect(r.fer).toBe(r.feriesAttendus);
    expect(erreurs).toEqual([]);
  });

  test('l’accueil (02/11/2026) : dates de la lignée dans les 7 jours, chacune avec son bouton Google Agenda', async ({ page }) => {
    const erreurs = await ouvrir(page);
    await preparer(page);
    const r = await page.evaluate(() => {
      ZONE_CHOISIE = null; CAL_CFG = null;
      const avant = CONTENU;
      const j2 = ajouterJours(todayIso, 2), j5 = ajouterJours(todayIso, 5);
      CONTENU = Object.assign({}, CONTENU || {}, { rituels: [], dates_lignee: [
        { n: 'Point Boost test', du: j2, s: '19:00', e: '20:30', q: 'Point Boost', lien: 'https://meet.google.com/abc-defg-hij', d: 'Coaching en équipe' },
        { n: 'Forum test', du: j5, au: ajouterJours(j5, 1), q: 'Forum', lieu: 'Toulouse' },
        { n: 'Passée', du: ajouterJours(todayIso, -3), s: '10:00' },
        { n: 'Trop loin', du: ajouterJours(todayIso, 30) },
      ] });
      buildWeek();
      const el = document.getElementById('homeWeek');
      const dl = [...el.querySelectorAll('.wit.dl')].map(w => ({
        t: w.querySelector('b').textContent, hr: w.querySelector('.hr').textContent,
        visio: !!w.querySelector('a[href^="https://meet.google.com"]'),
        g: (w.querySelector('a.gcal') || {}).href || '' }));
      CONTENU = avant;
      return dl;
    });
    expect(r.map(x => x.t)).toEqual(['Point Boost test', 'Forum test', 'Forum test']);   // le forum, chaque jour de sa plage
    expect(r[0].hr).toBe('19h – 20h30');
    expect(r[0].visio).toBe(true);
    const g = new URL(r[0].g);
    expect(g.hostname).toBe('calendar.google.com');
    expect(g.searchParams.get('text')).toBe('Point Boost test');
    expect(g.searchParams.get('dates')).toMatch(/^\d{8}T190000\/\d{8}T203000$/);
    expect(g.searchParams.get('details')).toContain('Coaching en équipe');
    expect(g.searchParams.get('details')).toContain('https://meet.google.com/abc-defg-hij');
    expect(new URL(r[1].g).searchParams.get('recur'), 'deux jours : un seul événement répété').toMatch(/^RRULE:FREQ=DAILY/);
    expect(erreurs).toEqual([]);
  });

  test('téléphone (390 px) : l’en-tête de semaine et la gouttière tiennent dans l’écran', async ({ browser }) => {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 800 } });
    const page = await ctx.newPage();
    await ouvrir(page);
    await preparer(page);
    const m = await page.evaluate(() => {
      ZONE_CHOISIE = null; CAL_CFG = null;
      document.querySelectorAll('section.view').forEach(v => v.classList.remove('on'));
      document.getElementById('v-reu').classList.add('on');
      const s = (id, start) => ({ id, title: 'Séance ' + id, start, end: start, lieu: 'Visio', pilotes: '', hor: '09:00',
                                  guests: [], wait: [], pub: '', max: 0, total: 0, k: 'r', url: '#' });
      document.getElementById('reuPast').checked = true;
      buildSimple('reu', [s(1, '2026-10-20'), s(2, '2026-11-11')], id => '#' + id, 'réunion');
      const L = document.documentElement.clientWidth, r = el => el.getBoundingClientRect();
      const deborde = sel => [...document.querySelectorAll(sel)].some(e => r(e).right > L + 1 || r(e).left < -1);
      const listeOk = !deborde('#reuList .wk-h, #reuList .wk-h *');
      CALST.reu = { mode: 'cal', month: '2026-11' };
      document.getElementById('reuList').hidden = true; document.getElementById('reuCalWrap').hidden = false;
      drawCal('reu');
      const g = document.querySelector('#reuCalWrap .cal-wk');
      const out = { ecran: L, listeOk, calOk: !deborde('#reuCalWrap .cal-grid *'), gout: Math.round(r(g).width),
                    ferMasque: getComputedStyle(document.querySelector('#reuCalWrap .cal-fer')).display,
                    page: document.documentElement.scrollWidth <= L };
      CALST.reu = { mode: 'list', month: null };
      return out;
    });
    expect(m.ecran).toBe(390);
    expect(m.listeOk).toBe(true);
    expect(m.calOk).toBe(true);
    expect(m.gout).toBeLessThanOrEqual(24);
    expect(m.ferMasque).toBe('none');
    expect(m.page).toBe(true);
    await ctx.close();
  });
});

/* ------------------------------------------------------------------ */
test.describe('Mes sessions — inscriptions et enregistrements', () => {
  // L'onglet ne montrait que les sessions mises de côté au signet. Il a désormais deux sous-onglets,
  // comme le Mail Manager : « Mes inscriptions » (relevées sur la liste des invités du réseau,
  // passées comprises) et « Mes enregistrements » (le signet).
  const preparer = page => page.evaluate(() => {
    document.getElementById('lock').style.display = 'none';
    document.getElementById('app').style.display = 'grid';
    window.__booted = true;
    SBUSER = { id: 'u1', email: 'moi@test.invalid' };
    MOI_ID = 20028;
    A.length = 0; R.length = 0; F.length = 0; E.length = 0;
    SURV = new Set();
    document.querySelectorAll('[data-v="surv"]').forEach(x => x.hidden = false);
    const futur = ajouterJours(todayIso, 10), passe = ajouterJours(todayIso, -20);
    window.__d = { futur, passe };
    // s(liste, type, id, date, invités) — « guests » est la liste des inscrits venue du réseau
    window.__s = (liste, k, id, start, guests) => {
      const a = { id, title: 'Séance ' + id, start, end: start, lieu: 'Visio', pilotes: 'Diane P.',
                  hor: '09:00', guests: guests || [], wait: [], pub: '', max: 20, total: 5,
                  k, url: '#', th: '', thRaw: '' };
      liste.push(a); return a;
    };
  });
  const rendu = (page, sub) => page.evaluate((sub) => {
    if (sub) showSurvSub(sub);
    buildSurv();
    const pastille = id => { const b = document.getElementById(id); return b.hidden ? '' : b.textContent; };
    return {
      sub: SURV_SUB,
      onglets: [...document.querySelectorAll('#survSub button')].map(b => b.dataset.s + (b.classList.contains('on') ? '*' : '')),
      pastilles: [pastille('survNIns'), pastille('survNGar')],
      cartes: [...document.querySelectorAll('#survList .ev .body a.t')].map(a => a.textContent),
      passees: !!document.querySelector('#survList .passe-h'),
      vide: (document.querySelector('#survList > .surv-vide') || {}).textContent || '',
      casePassees: !document.getElementById('survPastLbl').hidden,
      nPassees: document.getElementById('survPastN').textContent,
      note: document.getElementById('survNote').textContent,
    };
  }, sub);

  test('les inscriptions des quatre listes remontent, sans rien de ce qui ne me concerne pas', async ({ page }) => {
    const erreurs = await ouvrir(page);
    await preparer(page);
    const r = await page.evaluate(() => {
      const { futur, passe } = window.__d, s = window.__s;
      s(A, 'a', 1, futur, [20028]);            // atelier à venir, je suis inscrit
      s(A, 'a', 2, futur, [30001]);            // atelier où quelqu'un d'autre est inscrit
      s(A, 'a', 3, passe, [20028, 30001]);     // atelier passé : mon historique
      s(R, 'r', 4, futur, [20028]);
      s(F, 'f', 5, futur, ['20028']);          // le réseau renvoie parfois l'identifiant en texte
      s(E, 'e', 6, futur, []);
      const ids = inscritObjets().map(o => o.cle);
      MOI_ID = null;
      const sansMoi = inscritObjets().length;   // tant que l'identité n'est pas résolue : rien
      MOI_ID = 20028;
      return { ids, sansMoi };
    });
    expect(r.ids).toEqual(['a:3', 'a:1', 'r:4', 'f:5']);   // triés par date : le passé d'abord
    expect(r.sansMoi).toBe(0);
    expect(erreurs).toEqual([]);
  });

  test('deux sous-onglets : les inscriptions par défaut, les enregistrements à côté', async ({ page }) => {
    const erreurs = await ouvrir(page);
    await preparer(page);
    await page.evaluate(() => {
      const { futur } = window.__d, s = window.__s;
      s(A, 'a', 1, futur, [20028]);            // inscrit
      s(A, 'a', 2, futur, []);                 // enregistré seulement
      s(R, 'r', 3, futur, []);                 // enregistré seulement
      SURV = new Set(['a:2', 'r:3']);
    });
    const ins = await rendu(page);
    expect(ins.sub, 'on arrive sur les inscriptions').toBe('ins');
    expect(ins.onglets).toEqual(['ins*', 'gardes', 'alr']);   // « Mes alertes » depuis le 27/09/2026
    expect(ins.pastilles, 'chaque sous-onglet annonce ce qui lui reste à venir').toEqual(['1', '2']);
    expect(ins.cartes).toEqual(['Séance 1']);
    expect(ins.note).toContain('Inscriptions relevées');
    const gardes = await rendu(page, 'gardes');
    expect(gardes.onglets).toEqual(['ins', 'gardes*', 'alr']);
    expect(gardes.cartes).toEqual(['Séance 2', 'Séance 3']);
    expect(gardes.note).toContain('Places relevées');
    expect(erreurs).toEqual([]);
  });

  test('une session à la fois inscrite et enregistrée ne compte que côté inscriptions', async ({ page }) => {
    await ouvrir(page);
    await preparer(page);
    await page.evaluate(() => {
      const { futur } = window.__d, s = window.__s;
      s(A, 'a', 1, futur, [20028]);
      SURV = new Set(['a:1']);                 // je l'avais mise de côté avant de m'inscrire
    });
    const ins = await rendu(page);
    expect(ins.pastilles).toEqual(['1', '']);
    expect(ins.cartes).toEqual(['Séance 1']);
    const signet = await page.evaluate(() => document.querySelectorAll('#survList .surv-btn.on').length);
    expect(signet, 'le signet reste allumé sur la carte').toBe(1);
    const gardes = await rendu(page, 'gardes');
    expect(gardes.cartes, 'elle n’est pas comptée une deuxième fois').toEqual([]);
    expect(gardes.vide).toContain('Rien d’enregistré');
  });

  test('les passées sont repliées, et la case porte sur le sous-onglet affiché', async ({ page }) => {
    const erreurs = await ouvrir(page);
    await preparer(page);
    await page.evaluate(() => {
      const { futur, passe } = window.__d, s = window.__s;
      s(A, 'a', 1, futur, [20028]);
      s(A, 'a', 2, passe, [20028]);            // historique de participation
      s(A, 'a', 3, passe, [20028]);
      s(R, 'r', 4, futur, []);
      s(R, 'r', 5, passe, []);                 // enregistrée passée
      SURV = new Set(['r:4', 'r:5']);
    });
    const ins = await rendu(page);
    expect(ins.cartes).toEqual(['Séance 1']);
    expect(ins.passees).toBe(false);
    expect(ins.casePassees, 'la case apparaît dès qu’il y a du passé').toBe(true);
    expect(ins.nPassees, 'le compte est celui du sous-onglet affiché').toBe('(2)');
    const insOuvert = await page.evaluate(() => {
      document.getElementById('survPast').checked = true;
      buildSurv();
      return { cartes: [...document.querySelectorAll('#survList .ev .body a.t')].map(a => a.textContent),
               passees: !!document.querySelector('#survList .passe-h') };
    });
    expect(insOuvert.cartes).toEqual(['Séance 1', 'Séance 3', 'Séance 2']);   // les plus récentes d'abord
    expect(insOuvert.passees).toBe(true);
    const gardes = await rendu(page, 'gardes');
    expect(gardes.nPassees, 'l’autre sous-onglet a son propre compte').toBe('(1)');
    expect(gardes.cartes).toEqual(['Séance 4', 'Séance 5']);   // la case reste cochée
    expect(erreurs).toEqual([]);
  });

  test('chaque sous-onglet dit ce qu’il faut quand il est vide', async ({ page }) => {
    await ouvrir(page);
    await preparer(page);
    const insVide = await rendu(page);
    expect(insVide.vide).toContain('Aucune inscription pour l’instant');
    expect(insVide.casePassees).toBe(false);
    expect(insVide.pastilles).toEqual(['', '']);
    const gardesVide = await rendu(page, 'gardes');
    expect(gardesVide.vide).toContain('Rien d’enregistré');
    // seulement du passé : le sous-onglet le dit, et la case permet de l'ouvrir
    const passeSeul = await page.evaluate(() => {
      window.__s(A, 'a', 1, window.__d.passe, [20028]);
      showSurvSub('ins'); buildSurv();
      return { vide: (document.querySelector('#survList > .surv-vide') || {}).textContent || '',
               casePassees: !document.getElementById('survPastLbl').hidden,
               note: document.getElementById('survNote').textContent };
    });
    expect(passeSeul.vide).toBe('Aucune inscription à venir.');
    expect(passeSeul.casePassees).toBe(true);
    expect(passeSeul.note, 'rien à venir : pas de relevé à annoncer').toBe('');
  });

  test('inscrit : un badge sur la carte, et les alertes de places restent affichées', async ({ page }) => {
    const erreurs = await ouvrir(page);
    await preparer(page);
    const r = await page.evaluate(() => {
      const { futur } = window.__d;
      const base = { title: 'Tendu', start: futur, end: futur, lieu: 'Visio', pilotes: '', hor: '',
                     wait: [], pub: '', max: 20, k: 'a', url: '#', tkey: 'x' };
      const tendu = Object.assign({}, base, { id: 1, total: 19, guests: [20028] });
      const tenduSansMoi = Object.assign({}, base, { id: 2, total: 19, guests: [] });
      const complet = Object.assign({}, base, { id: 3, total: 20, guests: [20028] });
      SAME = new Map([['x', [tendu, tenduSansMoi, complet,
                             { id: 9, title: 'Autre date', start: ajouterJours(futur, 7), end: ajouterJours(futur, 7),
                               lieu: 'Visio', max: 20, total: 1, guests: [], url: '#', tkey: 'x', hor: '' }]]]);
      const lire = x => { const d = document.createElement('div'); d.innerHTML = evExtras(x); return {
        badge: !!d.querySelector('.xtra.insc'),
        tendu: !!d.querySelector('.xtra.places.tendu'),
        full: !!d.querySelector('.xtra.places.full'),
        places: (d.querySelector('.xtra.places') || {}).textContent || '',
        alt: !!d.querySelector('.xtra.alt'),
      }; };
      return { moi: lire(tendu), autre: lire(tenduSansMoi), moiComplet: lire(complet) };
    });
    expect(r.moi.badge, 'ma séance porte le badge Inscrit').toBe(true);
    expect(r.autre.badge).toBe(false);
    // Inscrit ou non, savoir qu'une séance se remplit sert à orienter un invité vers une autre date
    expect(r.moi.tendu, 'l’alerte reste même inscrit').toBe(true);
    expect(r.moi.places).toBe('19/20 · plus que 1 place');
    expect(r.autre.tendu).toBe(true);
    expect(r.moiComplet.badge).toBe(true);
    expect(r.moiComplet.full, 'complet reste signalé').toBe(true);
    expect(r.moiComplet.alt, 'et les autres dates restent proposées').toBe(true);
    expect(erreurs).toEqual([]);
  });

  test('l’onglet s’appelle « Mes sessions », le sous-onglet passe dans l’adresse, #enregistre marche encore', async ({ page }) => {
    await ouvrir(page);
    await preparer(page);
    const r = await page.evaluate(() => {
      majOngletSurv();
      const b = document.querySelector('nav.tabs [data-v="surv"]');
      showSurvSub('ins');
      const hashIns = hashFor('surv');
      showSurvSub('gardes');
      const hashGardes = hashFor('surv');
      applyState('surv', new URLSearchParams('s=mes-inscriptions'));
      const revenu = SURV_SUB;
      applyState('surv', new URLSearchParams('s=signets'));   // raccourci accepté
      const raccourci = SURV_SUB;
      showSurvSub('ins');
      location.hash = '#enregistre';
      HASH_INITIAL = location.hash; HASH_APPLIQUE = false;
      routeHash();
      return { titre: b.title, libelle: b.querySelector('.l').textContent,
               bas: document.querySelector('nav.botbar [data-v="surv"] .l').textContent,
               slug: TAB_SLUG.surv, alias: SLUG_TAB.enregistre,
               hashIns, hashGardes, revenu, raccourci,
               vue: (document.querySelector('section.view.on') || {}).id };
    });
    expect(r.titre).toBe('Mes sessions');
    expect(r.libelle).toBe('Mes sessions');
    expect(r.bas, 'la barre du bas est étroite : libellé court').toBe('Sessions');
    expect(r.slug).toBe('mes-sessions');
    expect(r.alias).toBe('surv');
    expect(r.hashIns, 'le sous-onglet par défaut n’encombre pas l’adresse').toBe('#mes-sessions');
    expect(r.hashGardes).toBe('#mes-sessions?s=mes-enregistrements');
    expect(r.revenu).toBe('ins');
    expect(r.raccourci).toBe('gardes');
    expect(r.vue, 'un lien #enregistre déjà partagé doit continuer d’ouvrir l’onglet').toBe('v-surv');
  });
});

/* ------------------------------------------------------------------ */
test.describe('Mail Manager — alléger la saisie', () => {
  // Le formulaire faisait 1 578 px sur ordinateur et 2 022 px sur téléphone quel que soit son
  // remplissage. Ce qui est relevé par le réseau en est sorti, chaque section repliée dit ce
  // qu'elle contient, les deux semaines partagent un seul tableau et les habilitations ont leur
  // propre page.
  const poserMM = page => page.evaluate(() => {
    document.getElementById('lock').style.display = 'none';
    document.getElementById('app').style.display = 'grid';
    window.__booted = true; MOI_ID = 20028; MM_SEM = mmSemCour(); MM_OBJ = {}; MM_PREC = null;
    MM_PRODUITS = ['Assurance Vie']; MM_TOUT = false;
    document.querySelectorAll('section.view').forEach(v => v.classList.remove('on'));
    document.getElementById('v-mm').classList.add('on');
    document.querySelectorAll('#v-mm .subview').forEach(v => v.classList.toggle('on', v.id === 'sm-moi'));
    window.__auto = { statut: 'BEMAN', parrain: 'Diane P.', mgr: 'Marc L.', entree: '2024-03-01',
                      fn: 8, ftot: 13, filadh: 6, fil: 9, inv: { dm: 3, ad: 2, jr: 1 },
                      ag: [{ d: ajouterJours(todayIso, 12), t: 'Formation conformité' }] };
    window.__plein = { auto: window.__auto, p: { r0: 4, r1: 3, r2: 2, r2b: 1, rx: 1 },
                       c: { r0: 2 }, av: { r1: 3, r2: 3 },
                       prod: { va: 24500, vaec: 8200 }, hab: { mia: { s: 'ok' } },
                       pf: 'Deux signatures.', cf: 'Relancer les R1.',
                       sous: [{ t: 'Assurance Vie', vi: 24500, vp: 0 }] };
    window.__rendre = d => { document.getElementById('mmMoi').innerHTML = mmCorps(d, '', false, MM_SEM); };
  });
  const lireSections = () => [...document.querySelectorAll('#mmMoi details.mm-sec')].map(d => ({
    n: d.querySelector('.n').textContent, titre: d.querySelector('.mmti').textContent, ouvert: d.open,
    res: (d.querySelector('.mmres') || {}).textContent ? d.querySelector('.mmres').textContent.replace(/[  ]/g, ' ').trim() : '' }));

  test('ce que le réseau relève sort du formulaire et tient dans un bandeau', async ({ page }) => {
    const erreurs = await ouvrir(page);
    await poserMM(page);
    const r = await page.evaluate(() => {
      window.__rendre({ auto: window.__auto });
      const el = document.getElementById('mmMoi');
      const syn = el.querySelector('details.mm-syn');
      return {
        bandeau: !!syn,
        replie: syn && !syn.open,
        puces: [...syn.querySelectorAll('summary .mmpu i')].map(i => i.textContent.replace(/\s+/g, ' ').trim()),
        dansBandeau: ['Statut FORMAN', 'Développement d’équipe', 'Objectifs FORMAN', 'Formations et événements à venir']
          .every(t => syn.textContent.includes(t)),
        sansChamp: [...el.querySelectorAll('details.mm-sec')].filter(d => !d.querySelectorAll('input,select,textarea').length).length,
        activite: !!syn.querySelector('select[data-mm="act"]'),
      };
    });
    expect(r.bandeau).toBe(true);
    expect(r.replie, 'le bandeau est replié par défaut').toBe(true);
    // 9 filleuls déclarés dont 6 adhérents : 3 invités pas encore adhérents
    expect(r.puces).toEqual(['BEMAN', 'Objectifs 8/13', 'Filleuls 6', 'DM 3', 'AD 2', '3 Jours 1',
      'Pas encore adhérents 3', 'À venir 1']);
    expect(r.dansBandeau).toBe(true);
    expect(r.sansChamp, 'toutes les sections restantes ont des champs').toBe(0);
    expect(r.activite).toBe(true);
    expect(erreurs).toEqual([]);
  });

  test('deux encadrés seulement : « Mes rendez-vous » et « Production »', async ({ page }) => {
    const erreurs = await ouvrir(page);
    await poserMM(page);
    const r = await page.evaluate((src) => {
      window.__rendre({ auto: window.__auto });
      const lire = new Function('return (' + src + ')()')();
      const s1 = document.querySelectorAll('#mmMoi details.mm-sec')[0];
      return { sections: lire.map(x => x.n + ' ' + x.titre),
               // tout ce qui touche aux deux semaines est dans le premier encadré
               dansRdv: ['Signatures / souscriptions', 'Faits marquants', 'Mon focus',
                         'Mes invités en séance', 'Mes séances'].every(t => s1.textContent.includes(t)),
               // plus de section « Habilitations » : elle a sa page
               hab: !!document.querySelector('#mmMoi [data-mm^="hab."]'),
               renvoi: !!document.querySelector('#mmMoi .mm-habl [data-mms="hab"]') };
    }, lireSections.toString());
    expect(r.sections).toEqual(['1 Mes rendez-vous', '2 Production']);
    expect(r.dansRdv, 'les trois anciens encadrés sont réunis dans le premier').toBe(true);
    expect(r.hab, 'aucun champ d’habilitation dans le formulaire').toBe(false);
    expect(r.renvoi, 'un renvoi vers la page des habilitations').toBe(true);
    expect(erreurs).toEqual([]);
  });

  test('un seul tableau : les rendez-vous en colonnes, les trois périodes en lignes', async ({ page }) => {
    const erreurs = await ouvrir(page);
    await poserMM(page);
    const r = await page.evaluate(() => {
      MM = { semaine: MM_SEM, statut: 'brouillon', donnees: JSON.parse(JSON.stringify(window.__plein)) };
      MM_PREC = { donnees: { p: { r0: 3, r1: 4, r2: 2, r2b: 0, rx: 0 }, av: { r1: 1 } } };
      window.__rendre(MM.donnees);
      const t = document.querySelector('#mmMoi .mm-rdv');
      const lignes = [...t.querySelectorAll('tbody tr')].map(tr => ({
        lib: tr.querySelector('td.lb').textContent.replace(/\s+/g, ' ').trim(),
        champs: [...tr.querySelectorAll('td.num')].map(td => {
          const i = td.querySelector('input');
          return i ? i.dataset.mm : td.textContent.trim();
        }),
        dlt: [...tr.querySelectorAll('td.num .dlt')].map(x => x.textContent),
      }));
      const tot = () => ['mmRdvTotP', 'mmRdvTotC', 'mmRdvTotA'].map(i => document.getElementById(i).textContent);
      const avant = tot();
      // une frappe met le total de SA ligne à jour, sans redessiner le tableau
      const champ = t.querySelector('input[data-mm="c.r1"]');
      champ.value = '5'; champ.dispatchEvent(new Event('input', { bubbles: true }));
      return { entetes: [...t.querySelectorAll('thead th')].map(th => th.textContent.trim()),
               lignes, avant, apres: tot(),
               memeChamp: document.querySelector('#mmMoi .mm-rdv input[data-mm="c.r1"]') === champ };
    });
    const [nP, nC] = await page.evaluate(() => [mmNo(vAddDays(MM_SEM, -7)), mmNo(MM_SEM)]);
    expect(r.entetes).toEqual(['Période', 'R0', 'R1', 'R2', 'RX', 'Total']);
    expect(r.lignes.map(l => l.lib)).toEqual([`ÉcouléeS${nP}`, `En coursS${nC}`, `Semaines suivantesdès S${nC + 1 > 52 ? 1 : nC + 1}`]);
    expect(r.lignes[0].champs).toEqual(['p.r0', 'p.r1', 'p.r2', 'p.rx', '10']);
    expect(r.lignes[1].champs).toEqual(['c.r0', 'c.r1', 'c.r2', 'c.rx', '2']);
    expect(r.lignes[2].champs).toEqual(['av.r0', 'av.r1', 'av.r2', 'av.rx', '6']);
    // l'écart n'a de sens que là où il y a un précédent : l'écoulée et l'avance
    expect(r.lignes[0].dlt).toEqual(['+1', '-1', '+1']);
    expect(r.lignes[1].dlt, 'la semaine en cours n’a pas de précédent').toEqual([]);
    expect(r.lignes[2].dlt, 'av.r1 : 3 contre 1 · av.r2 : 3 contre 0').toEqual(['+2', '+3']);
    expect(r.avant).toEqual(['10', '2', '6']);
    expect(r.apres, 'seul le total de la ligne saisie bouge').toEqual(['10', '7', '6']);
    expect(r.memeChamp, 'le tableau n’est pas redessiné : le curseur reste dans le champ').toBe(true);
    expect(erreurs).toEqual([]);
  });

  test('une section repliée dit ce qu’elle contient, et une section vide reste ouverte', async ({ page }) => {
    const erreurs = await ouvrir(page);
    await poserMM(page);
    const vide = await page.evaluate((src) => {
      window.__rendre({ auto: window.__auto });
      return new Function('return (' + src + ')()')();
    }, lireSections.toString());
    // formulaire neuf : seul le tableau des rendez-vous s'ouvre — c'est ce qu'on vient remplir.
    // La production annonce son contenu dans son intitulé et s'ouvre à la demande.
    expect(vide.map(x => x.ouvert)).toEqual([true, false]);
    expect(vide.every(x => x.res === '')).toBe(true);

    const plein = await page.evaluate((src) => {
      window.__rendre(window.__plein);
      return new Function('return (' + src + ')()')();
    }, lireSections.toString());
    expect(plein.map(x => x.ouvert), 'une section remplie se replie').toEqual([false, false]);
    expect(plein[0].res).toBe('Écoulée : R0 4 · R1 3 · R2 2 · RX 1'
      + ' — En cours : R0 2 — Semaines suivantes : 6 — 24 500 € signé');
    expect(plein[1].res).toBe('VA VC 24 500 € · VA EC 8 200 €');
    expect(erreurs).toEqual([]);
  });

  test('« Tout déplier » ouvre tout et le choix reste sur l’appareil', async ({ page }) => {
    await ouvrir(page);
    await poserMM(page);
    const r = await page.evaluate(() => {
      window.__rendre(window.__plein);
      // l'historique des sessions (details.mm-hist, imbriqué) garde son propre pliage
      const plis = () => [...document.querySelectorAll('#mmMoi details.mm-sec, #mmMoi details.mm-syn')];
      const avant = plis().filter(d => d.open).length;
      MM_TOUT = true;
      window.__rendre(window.__plein);
      const apres = plis().filter(d => d.open).length;
      const total = plis().length;
      const hist = document.querySelector('#mmMoi details.mm-hist');
      const libelle = document.getElementById('mmPlier').textContent;
      MM_TOUT = false;
      return { avant, apres, total, libelle, hist: !hist || !hist.open };
    });
    expect(r.avant, 'rempli, tout est replié').toBe(0);
    expect(r.apres, 'tout déplié : bandeau compris').toBe(r.total);
    expect(r.total, 'le bandeau et les deux encadrés').toBe(3);
    expect(r.hist, 'l’historique imbriqué garde son pliage').toBe(true);
    expect(r.libelle).toBe('Tout replier');
  });

  test('le formulaire rempli tient sur un écran, et Entrée suit les périodes', async ({ page }) => {
    const erreurs = await ouvrir(page);
    await poserMM(page);
    const h = await page.evaluate(() => {
      window.__rendre(window.__plein);
      return Math.round(document.getElementById('mmMoi').getBoundingClientRect().height);
    });
    // avant : 1 578 px quel que soit le remplissage
    expect(h, 'formulaire rempli, état par défaut').toBeLessThan(700);

    const nav = await page.evaluate(() => {
      MM_TOUT = true; window.__rendre(window.__plein); MM_TOUT = false;
      const suivant = (sel) => {
        const el = document.querySelector('#mmMoi input[data-mm="' + sel + '"]');
        el.focus();
        el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        return document.activeElement.dataset.mm;
      };
      return { depuisR0: suivant('p.r0'), finLigne: suivant('p.rx'), ligne2: suivant('c.rx') };
    });
    // une ligne = une période : on remplit toute la semaine écoulée, puis la suivante
    expect(nav.depuisR0).toBe('p.r1');
    expect(nav.finLigne, 'en fin de ligne on passe à la période suivante').toBe('c.r0');
    expect(nav.ligne2).toBe('av.r0');
    expect(erreurs).toEqual([]);
  });

  test('téléphone : le tableau reste un tableau et défile, la colonne des périodes suit', async ({ browser }) => {
    // Régression du 17/09/2026 : la règle mobile « .mm-tbl td[data-l] » (plus spécifique que
    // « .mm-rdv td ») transformait chaque case en grille — les compteurs tombaient à 6 px de large.
    const ctx = await browser.newContext({ viewport: { width: 390, height: 900 }, timezoneId: 'Europe/Paris', locale: 'fr-FR' });
    const page = await ctx.newPage();
    await ouvrir(page);
    await poserMM(page);
    const r = await page.evaluate(() => {
      window.__rendre(window.__plein);
      document.querySelector('#mmMoi details.mm-sec').open = true;
      const t = document.querySelector('#mmMoi .mm-rdv'), wrap = t.parentElement;
      const cs = e => getComputedStyle(e), L = document.documentElement.clientWidth;
      const td = t.querySelectorAll('tbody tr td')[1];
      return { ecran: L,
               cellule: cs(td).display,
               champ: Math.round(td.querySelector('input').getBoundingClientRect().width),
               table: Math.round(t.getBoundingClientRect().width),
               dispo: Math.round(wrap.getBoundingClientRect().width),
               defile: cs(wrap).overflowX,
               periodeCollante: cs(t.querySelector('td.lb')).position,
               // les boutons ± sortent sur téléphone : on saisit au clavier numérique
               boutons: cs(td.querySelector('button')).display,
               pageDeborde: document.documentElement.scrollWidth > L };
    });
    expect(r.cellule, 'une vraie cellule de tableau, pas une grille').toBe('table-cell');
    expect(r.champ, 'le compteur reste saisissable').toBeGreaterThan(35);
    expect(r.table, 'le tableau garde sa largeur naturelle').toBeGreaterThan(r.dispo);
    expect(r.defile, 'et c’est le conteneur qui défile').toBe('auto');
    expect(r.periodeCollante).toBe('sticky');
    expect(r.boutons).toBe('none');
    expect(r.pageDeborde, 'la page elle-même ne défile pas latéralement').toBe(false);
    await ctx.close();
  });

  // Règle du 27/10/2026 : une formation continue n'est due que pour une habilitation obtenue avant le 30/09.
  test('formations continues : seulement pour les habilitations obtenues avant le 30/09', async ({ page }) => {
    const erreurs = await ouvrir(page);
    await poserMM(page);
    const r = await page.evaluate(() => {
      const an = todayIso.slice(0, 4);
      MM = { semaine: MM_SEM, statut: 'brouillon', donnees: { hab: {
        mia:    { s: 'ok', d: '15/03/' + an },         // avant le 30/09 : FC Assurance due
        miobsp: { s: 'ok', d: '15/10/' + an },         // après : ni FC IOBSP ni FC Immobilier cette année
        alpsi:  { s: 'encours', d: '01/02/' + an },    // pas obtenue : pas due…
        cif:    { s: 'ok', d: '10/09/' + (an - 1) },   // …mais le CIF l'est : FC ALPSI / CIF due
        fiobsp: { s: 'afaire' } } } };
      const dues = () => mmFCRequises(MM.donnees).map(x => x[0]);
      const avant = dues();
      const txt = mmTexte(MM.donnees, 'Moi', MM_SEM);
      // en direct : le CIF repasse « en cours » → la ligne ALPSI / CIF disparaît sans redessiner la page
      document.querySelectorAll('section.view').forEach(v => v.classList.remove('on'));
      const vm = document.getElementById('v-mm'); vm.classList.add('on'); vm.hidden = false;
      showMMSub('hab'); buildMM();
      const lignes = () => [...document.querySelectorAll('#mmFCBox tbody tr td:first-child')].map(t => t.textContent);
      const l1 = lignes();
      const sel = document.querySelector('select[data-mm="hab.cif.s"]'); sel.dataset.temoin = '1';
      sel.value = 'encours'; sel.dispatchEvent(new Event('change', { bubbles: true }));
      return new Promise(ok => setTimeout(() => ok({ avant, txt, l1, l2: lignes(),
        note: document.getElementById('mmFCBox').textContent, meme: !!document.querySelector('[data-temoin]'),
        compte: document.querySelector('#mmHab .mm-sem').textContent }), 30));
    });
    expect(r.avant).toEqual(['fmia', 'falpsi']);
    expect(r.txt, 'une FC non due n’apparaît pas dans l’export').not.toContain('FC IOBSP');
    expect(r.l1).toEqual(['FC Assurance (MIA)', 'FC ALPSI / CIF']);
    expect(r.l2).toEqual(['FC Assurance (MIA)']);
    expect(r.note).toContain('Pas à faire');
    expect(r.note).toContain('FC IOBSP');
    expect(r.note).toContain('FC Immobilier (habilitation MIOBSP');
    expect(r.meme, 'la page n’est pas redessinée').toBe(true);
    expect(r.compte).toBe('2 / 4 validées');
    expect(erreurs).toEqual([]);
  });

  test('les habilitations ont leur page, après « Mes objectifs »', async ({ page }) => {
    const erreurs = await ouvrir(page);
    await poserMM(page);
    const r = await page.evaluate(() => {
      const onglets = [...document.querySelectorAll('#mmSub button')].map(b => b.dataset.s);
      MM = { semaine: MM_SEM, statut: 'brouillon', donnees: JSON.parse(JSON.stringify(window.__plein)) };
      document.getElementById('mmHab').innerHTML = mmHabPage();
      const page1 = document.getElementById('mmHab');
      // une semaine passée : la page passe en lecture
      const cour = MM_SEM;
      MM_SEM = vAddDays(MM_SEM, -7);
      const lecture = mmHabPage();
      MM_SEM = cour;
      showMMSub('hab');
      const url = tabState('mm').get('s');
      showMMSub('moi');
      return { onglets, url,
               champs: page1.querySelectorAll('[data-mm^="hab."]').length,
               compte: page1.querySelector('.mm-sem').textContent,
               vue: document.querySelector('#sm-hab') !== null,
               lectureSansChamp: !/data-mm="hab\./.test(lecture),
               lectureNote: lecture.includes('reviens à la semaine en cours') };
    });
    expect(r.onglets, '« Mes habilitations » vient après « Mes objectifs »').toEqual(['moi', 'mur', 'obj', 'hab']);
    expect(r.vue).toBe(true);
    // MIA validée (sans date) : FC Assurance due ; FC IOBSP, Immobilier (IOBSP) et ALPSI / CIF non
    expect(r.champs, '4 habilitations × 3 champs + examen AMF du CIF + 1 formation due × 2 champs + séminaire Toulouse du/au').toBe(17);
    expect(r.compte).toBe('1 / 4 validées');
    expect(r.url).toBe('mes-habilitations');
    expect(r.lectureSansChamp, 'une semaine passée s’affiche en lecture').toBe(true);
    expect(r.lectureNote).toBe(true);
    expect(erreurs).toEqual([]);
  });
});

/* ------------------------------------------------------------------ */
test.describe('Ajouter à Google Agenda', () => {
  // Chaque séance à venir (atelier, Parcours Découverte, réunion, formation, événement) porte un
  // lien qui ouvre le formulaire de Google Agenda déjà rempli. Sur plusieurs jours : UN seul lien,
  // événement du premier jour répété chaque jour jusqu'au dernier (recur=RRULE, décision du
  // 31/10/2026, remplace « un lien par jour » du 22/09), jamais une plage continue.
  const lire = liens => liens.map(h => {
    const u = new URL(h); const p = u.searchParams;
    return { hote: u.host + u.pathname, action: p.get('action'), text: p.get('text'), dates: p.get('dates'),
             ctz: p.get('ctz'), location: p.get('location'), details: p.get('details'), recur: p.get('recur') };
  });
  const poserSeances = page => page.evaluate(() => {
    document.getElementById('lock').style.display = 'none';
    document.getElementById('app').style.display = 'grid';
    window.__booted = true;
    A.length = 0; R.length = 0; F.length = 0; E.length = 0;
    SITES = { 7: ['Salle Kairos', 'Nantes', '3 rue de la Paix', '44000', ''] };
    const j = n => ajouterJours(todayIso, n);
    const base = { pilotes: 'Diane P.', guests: [], wait: [], pub: '', max: 0, total: 0, th: '', thRaw: '', pw: '', link: '', siteId: null };
    const s = (liste, k, o) => { const a = Object.assign({}, base, { k, url: 'https://exemple.invalid/' + k + '/' + o.id }, o); liste.push(a); return a; };
    window.__g = {
      un:     s(A, 'a', { id: 1, title: 'Atelier un jour', start: j(5), end: j(5), lieu: 'Nantes', hor: '09:30 - 12:00', siteId: 7 }),
      trois:  s(F, 'f', { id: 2, title: '3 Jours', start: j(8), end: j(10), lieu: 'Nantes', hor: '09:00 - 18:00' }),
      encours:s(E, 'e', { id: 3, title: 'Séminaire', start: j(-1), end: j(1), lieu: 'Visio', hor: '' }),
      visio:  s(R, 'r', { id: 4, title: 'Réunion', start: j(3), end: j(3), lieu: 'Visio', hor: '20:00 - 21:30', link: 'https://zoom.invalid/j/1', pw: 'abc' }),
      passe:  s(A, 'a', { id: 5, title: 'Passé', start: j(-4), end: j(-4), lieu: 'Nantes', hor: '09:00 - 12:00' }),
      j: { 5: j(5), 8: j(8), 9: j(9), 10: j(10), m1: j(-1), 0: j(0), 1: j(1), 2: j(2), 3: j(3) },
    };
  });
  const liensDe = (page, cle) => page.evaluate(cle => {
    const d = document.createElement('div'); d.innerHTML = evExtras(window.__g[cle]);
    return [...d.querySelectorAll('a.gcal, a.gcal-j')].map(a => a.href);
  }, cle);
  const c = iso => iso.replace(/-/g, '');

  test('une séance d’un jour : un seul lien, horaires en heure de Paris, lieu et fiche', async ({ page }) => {
    const erreurs = await ouvrir(page);
    await poserSeances(page);
    const j = await page.evaluate(() => window.__g.j);
    const [e] = lire(await liensDe(page, 'un'));
    expect(e.hote).toBe('calendar.google.com/calendar/render');
    expect(e.action).toBe('TEMPLATE');
    expect(e.text).toBe('Atelier un jour');
    expect(e.dates).toBe(c(j[5]) + 'T093000/' + c(j[5]) + 'T120000');
    expect(e.ctz).toBe('Europe/Paris');
    expect(e.location).toBe('Salle Kairos, 3 rue de la Paix, 44000 Nantes');
    expect(e.details).toContain('Animé par : Diane P.');
    expect(e.details).toContain('https://exemple.invalid/a/1');
    expect(e.recur).toBeNull();
    expect((await liensDe(page, 'un')).length).toBe(1);
    expect(erreurs).toEqual([]);
  });

  test('sur plusieurs jours : un seul lien, répété chaque jour jusqu’au dernier jour', async ({ page }) => {
    const erreurs = await ouvrir(page);
    await poserSeances(page);
    const j = await page.evaluate(() => window.__g.j);
    const ev = lire(await liensDe(page, 'trois'));
    expect(ev.length).toBe(1);
    expect(ev[0].dates).toBe(c(j[8]) + 'T090000/' + c(j[8]) + 'T180000');
    expect(ev[0].recur).toBe('RRULE:FREQ=DAILY;INTERVAL=1;UNTIL=' + c(j[10]) + 'T235959Z');
    expect(ev[0].text).toBe('Formation · 3 Jours');
    expect(ev[0].details).toContain('Séance sur 3 jours');
    expect(erreurs).toEqual([]);
  });

  test('une séance en cours : la série démarre aujourd’hui, en journée entière sans horaire', async ({ page }) => {
    const erreurs = await ouvrir(page);
    await poserSeances(page);
    const j = await page.evaluate(() => window.__g.j);
    const ev = lire(await liensDe(page, 'encours'));
    expect(ev.length).toBe(1);
    expect(ev[0].dates).toBe(c(j[0]) + '/' + c(j[1]));
    expect(ev[0].recur).toBe('RRULE:FREQ=DAILY;INTERVAL=1;UNTIL=' + c(j[1]));
    expect(ev[0].text).toBe('Événement · Séminaire');
    expect(erreurs).toEqual([]);
  });

  test('une visio : le lien et le mot de passe dans l’événement ; une séance passée : rien', async ({ page }) => {
    const erreurs = await ouvrir(page);
    await poserSeances(page);
    const [e] = lire(await liensDe(page, 'visio'));
    expect(e.text).toBe('Réunion d’équipe · Réunion');
    expect(e.location).toBe('https://zoom.invalid/j/1');
    expect(e.details).toContain('Visio : https://zoom.invalid/j/1 (mot de passe : abc)');
    expect(await liensDe(page, 'passe')).toEqual([]);
    expect(erreurs).toEqual([]);
  });

  test('le bouton apparaît dans les listes (ateliers, réunions, formations, événements)', async ({ page }) => {
    const erreurs = await ouvrir(page);
    await poserSeances(page);
    const n = await page.evaluate(() => {
      rafraichirListes();
      const compte = id => document.querySelectorAll('#' + id + ' a.gcal, #' + id + ' a.gcal-j').length;
      return { cat: compte('catList'), reu: compte('reuList'), for: compte('forList'), evt: compte('evtList') };
    });
    expect(n.cat).toBeGreaterThanOrEqual(1);
    expect(n.reu).toBe(1);
    expect(n.for).toBe(1);
    expect(n.evt).toBe(1);
    expect(erreurs).toEqual([]);
  });
});

/* ------------------------------------------------------------------ */
test.describe('Mes alertes', () => {
  // Réseau minimal : un site à Vigneux (133), un autre (134), des séances de chaque type.
  // `nouv` date la publication : avant ou après la création de la règle (T0 = il y a 2 jours).
  const preparer = page => page.evaluate(() => {
    document.getElementById('lock').style.display = 'none';
    document.getElementById('app').style.display = 'grid';
    window.__booted = true;
    const j = n => { const d = new Date(); d.setDate(d.getDate() + n); return isoJour(d); };
    const il = h => new Date(Date.now() - h * 3600000).toISOString();
    SITES = { 133: ['FORMAN NANTES PAYS DE LA LOIRE', 'VIGNEUX DE BRETAGNE', 'Golf de Nantes RD 81', '44360', ''],
              134: ['FORMAN VAR SAINT MANDRIER', 'SAINT MANDRIER', 'Bureau du Port', '83430', ''] };
    const s = (k, id, titre, start, siteId, extra) => Object.assign({ k, id, th: '', thRaw: '', title: titre, start, end: start,
      lieu: siteId === 133 ? 'Vigneux' : 'Var', pilotes: 'Jean Dupont', hor: '09:00 - 12:00', siteId, max: 20, total: 5,
      guests: [], wait: [], link: '', pw: '', pub: '', hab: '', url: 'https://exemple.invalid/' + k + id }, extra || {});
    A.length = 0; R.length = 0; F.length = 0; E.length = 0;
    A.push(s('a', 1, 'Capital investissement (FCPI/FIP/FPCI)', j(20), 134, { th: 'PLACEMENTS', thRaw: 'PLACEMENTS' }),
           s('a', 2, 'Découverte Métier', j(10), 133, { th: 'PARCOURS DECOUVERTE', thRaw: 'PARCOURS DECOUVERTE' }),
           s('a', 3, 'Clefs de la communication', j(12), 134, { th: 'COMMUNICATION' }),
           s('a', 4, 'Fiscalité des fcpi', j(30), 133, { th: 'PLACEMENTS' }),                      // publiée AVANT la règle
           s('a', 5, 'Capital investissement (FCPI/FIP/FPCI)', j(-3), 134, { th: 'PLACEMENTS' }));   // passée
    R.push(s('r', 7, 'Réunion d’équipe Nantes', j(5), 133));
    NOUV = { 'a:1': il(5), 'a:2': il(6), 'a:3': il(7), 'a:4': il(72), 'a:5': il(8), 'r:7': il(9) };
    const t0 = il(48);
    window.__REGLES = () => [
      { id: 'rv', nom: 'Vigneux', active: true, cree_le: t0, criteres: { sites: ['133'] } },
      { id: 'rf', nom: 'Atelier FCPI', active: true, cree_le: t0, criteres: { types: ['at'], mots: 'fcpi' } },
    ];
  });
  // Faux Supabase : chaque requête est notée (table + chaîne d'appels), les lectures servent `tables`.
  const fauxSB = (page, tables) => page.evaluate((tables) => {
    window.__req = [];
    const q = (table) => {
      const r = { table, ops: [] };
      const b = new Proxy({}, { get(_, m) {
        if (m === 'then') return (ok, ko) => { window.__req.push(r);
          const lu = r.ops[0] && r.ops[0][0] === 'select';
          return Promise.resolve({ data: lu ? (tables[table] || []) : null, error: null }).then(ok, ko); };
        return (...a) => { r.ops.push([m, a]); return b; };
      } });
      return b;
    };
    SB = { from: q, rpc: async () => ({ data: null, error: null }) };
    SBUSER = { id: 'u1', email: 'moi@test.invalid' };
  }, tables);

  test('les critères : lieu, type, mots (sans accents ni casse), le Parcours Découverte à part', async ({ page }) => {
    const erreurs = await ouvrir(page);
    await preparer(page);
    const r = await page.evaluate(() => {
      const ids = c => alrSeances().filter(a => alrCorrespond(c, a)).map(a => a.k + a.id);
      return { vigneux: ids({ sites: ['133'] }), fcpi: ids({ types: ['at'], mots: 'FCPI' }),
               pd: ids({ types: ['pd'] }), ou: ids({ mots: 'communication, fiscalite' }),
               pil: ids({ types: ['r'], pilote: 'dupont' }), vide: ids({}) };
    });
    expect(r.vigneux).toEqual(['a2', 'a4', 'r7']);
    expect(r.fcpi).toEqual(['a1', 'a4', 'a5']);
    expect(r.pd).toEqual(['a2']);
    expect(r.ou).toEqual(['a3', 'a4']);
    expect(r.pil).toEqual(['r7']);
    expect(r.vide).toEqual([]);                 // une règle sans critère ne déclenche rien
    expect(erreurs).toEqual([]);
  });

  test('seules les séances publiées APRÈS la règle déclenchent, jamais deux fois, jamais une passée', async ({ page }) => {
    await ouvrir(page);
    await preparer(page);
    const r = await page.evaluate(() => {
      ALR_REGLES = window.__REGLES(); ALR = [];
      const d1 = alrADeclencher();
      const liste = d1.map(x => x.regle_id + '>' + x.cle).sort();
      ALR = d1.map(x => Object.assign({ vu_le: null }, x));
      const d2 = alrADeclencher().length;
      ALR = []; ALR_REGLES.forEach(x => x.active = false);
      const pause = alrADeclencher().length;
      // une règle « accessibles à mon statut » attend que le statut soit connu
      ALR_REGLES = [{ id: 'rs', nom: 'S', active: true, cree_le: window.__REGLES()[0].cree_le, criteres: { sites: ['133'], accessible: true } }];
      PARCOURS = null; if (DATA) DATA.statuts = {};
      const sansStatut = alrADeclencher().length;
      return { liste, d2, pause, sansStatut, photo: d1.find(x => x.cle === 'a:1').seance };
    });
    // a:4 (Vigneux et FCPI) a été publiée avant la règle ; a:5 est passée
    expect(r.liste).toEqual(['rf>a:1', 'rv>a:2', 'rv>r:7']);
    expect(r.d2).toBe(0);
    expect(r.pause).toBe(0);
    expect(r.sansStatut).toBe(0);
    expect(r.photo).toMatchObject({ type: 'at', titre: 'Capital investissement (FCPI/FIP/FPCI)', site: 'FORMAN VAR SAINT MANDRIER — SAINT MANDRIER' });
  });

  test('accueil : les alertes non vues en n°1, elles restent jusqu’au clic sur « Vu »', async ({ page }) => {
    const erreurs = await ouvrir(page);
    await preparer(page);
    await fauxSB(page, {});
    const r = await page.evaluate(async () => {
      ALR_REGLES = window.__REGLES(); ALR = []; ALR_OK = true;
      await alrDetecter();
      const ecrit = window.__req.find(x => x.table === 'alertes');
      buildHome(); buildAlertes(); buildAlertes();          // un nouveau rendu ne fait rien disparaître
      const home = document.getElementById('v-home');
      const premier = [...home.children].find(c => !c.hidden);
      const cartes = () => [...document.querySelectorAll('#homeAlertes .alr-it')].map(c => c.dataset.alrcle);
      const avant = cartes();
      const pastille = (document.querySelector('nav.botbar [data-v="home"] .alr-pt') || {}).textContent;
      window.__req = [];
      document.querySelector('#homeAlertes [data-alrvu="a:2"]').click();
      await new Promise(r => setTimeout(r, 30));
      const maj = window.__req.find(x => x.table === 'alertes');
      const apres = cartes();
      document.querySelector('#homeAlertes [data-alrvu="*"]').click();
      await new Promise(r => setTimeout(r, 30));
      return { premier: premier && premier.id, avant, apres, pastille,
               ecrit: ecrit && ecrit.ops.map(o => o[0]), nEcrits: ecrit && ecrit.ops[0][1][0].length,
               maj: maj && maj.ops.map(o => o[0]),
               fin: document.getElementById('homeAlertes').hidden,
               pastilleFin: !!document.querySelector('nav.botbar [data-v="home"] .alr-pt') };
    });
    expect(r.ecrit).toEqual(['upsert']);
    expect(r.nEcrits).toBe(3);
    expect(r.premier).toBe('homeAlertes');
    expect(r.avant.sort()).toEqual(['a:1', 'a:2', 'r:7']);
    expect(r.pastille).toBe('3');
    expect(r.maj).toEqual(['update', 'is', 'in']);
    expect(r.apres.sort()).toEqual(['a:1', 'r:7']);
    expect(r.fin).toBe(true);
    expect(r.pastilleFin).toBe(false);
    expect(erreurs).toEqual([]);
  });

  test('carte d’alerte : pavé date, lieu sans doublon, pas de « Nouveau », et le signet enregistre (28/09/2026)', async ({ page }) => {
    const erreurs = await ouvrir(page);
    await preparer(page);
    await fauxSB(page, {});
    const r = await page.evaluate(async () => {
      ALR_REGLES = window.__REGLES(); ALR = []; ALR_OK = true; SURV = new Set();
      await alrDetecter();
      buildHome(); buildAlertes();
      const carte = () => document.querySelector('#homeAlertes .alr-it[data-alrcle="a:2"]');
      const c = carte();
      const avant = { tuile: !!c.querySelector('.alr-dt .n'), nouveau: /Nouveau/.test(c.textContent),
                      lieu: c.querySelector('.alr-d').textContent, signet: c.querySelector('[data-surv]').textContent };
      window.__req = [];
      c.querySelector('[data-surv]').click();
      await new Promise(r => setTimeout(r, 30));
      const ins = window.__req.find(x => x.table === 'surveillances');
      return { avant, enregistre: SURV.has('a:2'), ins: ins && ins.ops[0][0],
               apres: carte().querySelector('[data-surv]').textContent, on: carte().querySelector('[data-surv]').classList.contains('on') };
    });
    expect(r.avant.tuile, 'pavé date').toBe(true);
    expect(r.avant.nouveau, 'pas de badge Nouveau sur une alerte').toBe(false);
    expect(r.avant.signet).toBe('Enregistrer');
    expect(r.ins).toBe('insert');
    expect(r.enregistre).toBe(true);
    expect(r.apres, 'la carte se redessine après le clic').toBe('Enregistrée');
    expect(r.on).toBe(true);
    expect(erreurs).toEqual([]);
  });

  test('alrLieu : capitales adoucies, ville pas répétée', async ({ page }) => {
    await ouvrir(page);
    const r = await page.evaluate(() => alrLieu('VIGNEUX DE BRETAGNE', 'FORMAN NANTES PAYS DE LA LOIRE — VIGNEUX DE BRETAGNE'));
    expect(r).toBe('Forman Nantes Pays de la Loire — Vigneux de Bretagne');
  });

  test('une alerte dont la séance a quitté le réseau reste affichée grâce à sa photo', async ({ page }) => {
    await ouvrir(page);
    await preparer(page);
    const r = await page.evaluate(() => {
      ALR_REGLES = window.__REGLES();
      ALR = [{ regle_id: 'rv', cle: 'a:999', apparue_le: new Date().toISOString(), vu_le: null,
               seance: { type: 'at', titre: 'Séance retirée', start: '2030-01-10', lieu: 'Vigneux' } }];
      buildAlertes();
      return document.getElementById('homeAlertes').textContent;
    });
    expect(r).toContain('Séance retirée');
    expect(r).toContain('n’est plus proposée par le réseau');
  });

  // Multi-sélecteurs (27/09/2026) : les intitulés de séances (historique compris) et les pilotes.
  // Pilotes = adhérents de l'annuaire + quiconque a déjà piloté ; la correspondance se fait sur le
  // nom exact d'un des pilotes (« Jean Dupont » ne doit pas attraper « Jean Dupontel »).
  test('séances et pilotes : autocomplétion, choix au clavier, correspondance exacte', async ({ page }) => {
    const erreurs = await ouvrir(page);
    await preparer(page);
    await fauxSB(page, { alertes_regles: [], alertes: [] });
    await page.evaluate(() => {
      M.length = 0; byId.clear();
      [[1, 'Jean Dupont'], [2, 'Jean Dupontel'], [3, 'Zoé Martin'], [4, 'Paul Ancien']].forEach(([id, name]) => { const m = { id, name }; M.push(m); byId.set(id, m); });
      ADH.clear(); [1, 2, 3].forEach(i => ADH.add(i));              // Paul Ancien n'est plus adhérent
      A[4].pilotes = 'Paul Ancien';                                   // …mais il a piloté (séance passée)
      A[2].pilotes = 'Jean Dupontel';
      ALR_REGLES = []; ALR = []; ALR_OK = true;
      showTab('surv'); curTab = 'surv'; showSurvSub('alr'); ALR_EDIT = {}; buildSurv();
    });
    // intitulés : « capi » propose l'atelier FCPI (une seule entrée, bien qu'il y ait deux dates)
    await page.fill('#alrTitQ', 'capi inv');
    const sug = await page.$$eval('#alrTitSug li[data-alrsug]', l => l.map(x => x.querySelector('.alr-sl').textContent));
    expect(sug).toEqual(['Capital investissement (FCPI/FIP/FPCI)']);
    await page.press('#alrTitQ', 'Enter');
    expect(await page.$$eval('#alrTitChips .alr-chip', l => l.map(x => x.firstChild.textContent))).toEqual(['Capital investissement (FCPI/FIP/FPCI)']);
    expect(await page.inputValue('#alrTitQ')).toBe('');
    // pilotes : les adhérents (même sans séance) et l'ancien pilote ; « dupont » : les deux Dupont
    await page.fill('#alrPilQ', '');
    await page.focus('#alrPilQ');
    const tous = await page.$$eval('#alrPilSug li[data-alrsug] .alr-sl', l => l.map(x => x.textContent));
    expect(tous.sort()).toEqual(['Jean Dupont', 'Jean Dupontel', 'Paul Ancien', 'Zoé Martin']);
    await page.fill('#alrPilQ', 'zoe');
    expect(await page.$$eval('#alrPilSug li[data-alrsug] .alr-sl', l => l.map(x => x.textContent))).toEqual(['Zoé Martin']);
    await page.fill('#alrPilQ', 'dupont');
    await page.press('#alrPilQ', 'ArrowDown');
    const choisi = await page.$eval('#alrPilSug li.on .alr-sl', x => x.textContent);
    await page.press('#alrPilQ', 'Enter');
    const r = await page.evaluate(() => {
      const c = alrLireForm();
      const ids = cr => alrSeances().filter(a => alrCorrespond(cr, a)).map(a => a.k + a.id);
      return { c, dupont: ids({ pilotes: [{ k: 'jean dupont', l: 'Jean Dupont' }] }),
               dupontel: ids({ pilotes: [{ k: 'jean dupontel', l: 'Jean Dupontel' }] }),
               fcpi: ids({ titres: [{ k: 'capital investissement fcpi fip fpci' }] }) };
    });
    expect(r.c.titres).toEqual([{ k: 'capital investissement fcpi fip fpci', l: 'Capital investissement (FCPI/FIP/FPCI)' }]);
    expect(r.c.pilotes.map(p => p.l)).toEqual([choisi]);
    expect(r.dupont).toEqual(['a1', 'a2', 'a4', 'r7']);              // a3 est pilotée par Jean Dupontel
    expect(r.dupontel).toEqual(['a3']);
    expect(r.fcpi).toEqual(['a1', 'a5']);
    // Retour arrière dans un champ vide : retire la dernière puce
    await page.fill('#alrTitQ', '');
    await page.press('#alrTitQ', 'Backspace');
    expect(await page.$$eval('#alrTitChips .alr-chip', l => l.length)).toBe(0);
    expect(erreurs).toEqual([]);
  });

  test('Mes sessions → Mes alertes : l’adresse, le formulaire et l’enregistrement', async ({ page }) => {
    const erreurs = await ouvrir(page);
    await preparer(page);
    await fauxSB(page, { alertes_regles: [], alertes: [] });
    await page.evaluate(() => { ALR_REGLES = []; ALR = []; ALR_OK = true; showTab('surv'); curTab = 'surv'; showSurvSub('alr'); buildSurv(); syncHash(false); });
    expect(await page.evaluate(() => location.hash)).toBe('#mes-sessions?s=mes-alertes');
    await page.click('#alrNew');
    await page.check('#alrForm input[name=alrS][value="133"]');
    const apercu = await page.textContent('#alrApercu');
    expect(apercu).toContain('3 séances à venir');
    expect(apercu).toContain('après');
    await page.click('#alrOk');
    await page.waitForTimeout(50);
    const ins = await page.evaluate(() => window.__req.filter(x => x.table === 'alertes_regles' && x.ops[0][0] === 'insert').map(x => x.ops[0][1][0]));
    expect(ins).toEqual([{ nom: 'VIGNEUX DE BRETAGNE', criteres: { types: [], sites: ['133'], titres: [], pilotes: [], mots: '', accessible: false } }]);
    // formulaire vide : refusé sans requête
    await page.click('#alrNew');
    const n = await page.evaluate(() => window.__req.length);
    await page.click('#alrOk');
    expect(await page.isVisible('#alrErr')).toBe(true);
    expect(await page.evaluate(() => window.__req.length)).toBe(n);
    expect(erreurs).toEqual([]);
  });
});

/* ------------------------------------------------------------------ */
test.describe('Mail Manager — formations suivies et (co)animées', () => {
  // 27/09/2026 : deux objectifs de plus, relevés dans le réseau sur l'exercice (1er août → aujourd'hui).
  test('le relevé : inscrit / pilote / copilote, Parcours à part, une université = une formation', async ({ page }) => {
    const erreurs = await ouvrir(page);
    const r = await page.evaluate(() => {
      document.getElementById('lock').style.display = 'none';
      document.getElementById('app').style.display = 'grid';
      window.__booted = true;
      const ech = mmEcheances();
      const j = n => { const d = new Date(); d.setDate(d.getDate() + n); return isoJour(d); };
      // une date passée DANS l'exercice (au plus tôt le 1er août) et une AVANT l'exercice
      const dansExo = j(-1) >= ech.debut ? (j(-3) >= ech.debut ? j(-3) : ech.debut) : ech.debut;
      const avant = vAddDays(ech.debut, -10);
      MOI_ID = 20028; byId.set(20028, { id: 20028, name: 'Florian PERREON' });
      const s = (k, id, titre, start, guests, pilotes, th) => ({ k, id, th: th || '', title: titre, start, end: start,
        pilotes: pilotes || '', guests: guests || [], url: '#' });
      A.length = 0; F.length = 0;
      A.push(s('a', 1, 'Clefs de la communication', dansExo, [20028]),                       // suivie
             s('a', 2, 'Découverte Métier', dansExo, [20028], '', 'PARCOURS DECOUVERTE'),     // Parcours : pas une formation suivie
             s('a', 3, 'Découverte Métier', dansExo, [], 'Florian Perréon, Zoé Martin', 'PARCOURS DECOUVERTE'), // pilote
             s('a', 4, 'Capital investissement', dansExo, [], 'Zoé Martin, florian perreon'),  // copilote
             s('a', 5, 'Atelier à venir', j(5), [20028], 'Florian PERREON'),                  // pas encore terminé
             s('a', 6, 'Avant l’exercice', avant, [20028], 'Florian PERREON'),               // exercice précédent
             s('a', 7, 'Homonyme partiel', dansExo, [], 'Florian PERREONNET'));               // pas moi
      F.push(s('f', 10, 'UNIVERSITE DU PATRIMOINE', dansExo, ['20028']),
             s('f', 11, 'Complément UDP', dansExo, [20028]),
             s('f', 12, 'Frais de gestion UDP', dansExo, [20028]));
      const fo = mmFormations(ech.debut, todayIso);
      const a = mmAuto(mmSemCour());
      return { fo, auto: [a.fsuiv, a.fanim], dansExo, deb: ech.debut };
    });
    // si l'exercice vient de commencer (1er août = aujourd'hui), rien n'est encore « terminé »
    test.skip(r.dansExo >= await page.evaluate(() => todayIso), 'exercice commencé aujourd’hui');
    expect(r.fo.suiv).toBe(2);                                   // a1 + l'université (3 lignes, une date)
    expect(r.fo.suivN).toEqual(['Clefs de la communication', 'UNIVERSITE DU PATRIMOINE']);
    expect(r.fo.anim).toBe(2);                                   // a3 (pilote) + a4 (copilote)
    expect(r.auto).toEqual([2, 2]);
    expect(erreurs).toEqual([]);
  });

  // « Invités en DM » = mes filleuls qui ont ASSISTÉ à une DM sur l'exercice (précision de Florian,
  // 27/09/2026) : un filleul devenu adhérent depuis compte toujours ; une DM à venir ne compte pas.
  test('Invités en DM : les filleuls venus en DM sur l’exercice, adhérents compris, une fois chacun', async ({ page }) => {
    const erreurs = await ouvrir(page);
    const r = await page.evaluate(() => {
      const ech = mmEcheances();
      const j = n => { const d = new Date(); d.setDate(d.getDate() + n); return isoJour(d); };
      const dansExo = j(-3) >= ech.debut ? j(-3) : ech.debut;
      MOI_ID = 20028; byId.set(20028, { id: 20028, name: 'Florian PERREON' });
      const fil = [{ id: 30001, name: 'Invitée Nonadherente' }, { id: 30004, name: 'Filleul Adherent' }, { id: 30005, name: 'Filleul Absent' }];
      fil.forEach(f => byId.set(f.id, f));
      children.set(norm('Florian PERREON'), fil);
      ADH.clear(); ADH.add(30004);
      const s = (id, titre, start, guests) => ({ k: 'a', id, th: 'PARCOURS DECOUVERTE', title: titre, start, end: start, pilotes: '', guests, url: '#' });
      A.length = 0; E.length = 0; F.length = 0;
      A.push(s(1, 'Découverte Métier matinée', dansExo, [20028, 30001, 30004]),
             s(2, 'Découverte métier visio', dansExo, ['30001']),                 // déjà comptée
             s(3, 'Découverte Métier', j(6), [20028, 30005]),                     // pas encore passée
             s(4, 'Atelier Démarrage', dansExo, [30005]),                          // sa DM date de l'exercice précédent : l'AD ne la recompte pas
             s(5, 'Découverte Métier', vAddDays(ech.debut, -20), [30005]));        // exercice précédent
      const d = mmDmAssistes(ech.debut, todayIso);
      const fo = mmFormations(ech.debut, todayIso);
      MM_OBJ = { dm_pmr: 10 };
      const el = document.createElement('div'); el.innerHTML = mmObjectifs();
      const ligne = [...el.querySelectorAll('tbody tr')].map(tr => tr.querySelector('td').textContent).find(t => t.startsWith('Invités en DM'));
      return { d, suiv: fo.suiv, ligne, dansExo };
    });
    test.skip(r.dansExo >= await page.evaluate(() => todayIso), 'exercice commencé aujourd’hui');
    expect(r.d.n).toBe(2);
    expect(r.d.noms.sort()).toEqual(['Filleul Adherent', 'Invitée Nonadherente']);
    expect(r.suiv, 'ma présence en DM n’est pas une formation suivie').toBe(0);
    expect(r.ligne).toContain('déjà 2 depuis le 1er août');
    expect(erreurs).toEqual([]);
  });

  // Cas réel de Florian (28/09/2026) : 4 filleuls venus en DM, mais le réseau n'en inscrit que 2 sur une DM ;
  // les 2 autres n'apparaissent que sur un Atelier Démarrage (l'un passé, l'autre à venir).
  test('DM prouvée par l’AD : 2 inscrits en DM + 1 AD passé + 1 AD à venir = 4, la mission 3.8 est validée', async ({ page }) => {
    await ouvrir(page);
    const r = await page.evaluate(() => {
      const j = n => { const d = new Date(); d.setDate(d.getDate() + n); return isoJour(d); };
      MOI_ID = 20028; byId.set(20028, { id: 20028, name: 'Florian PERREON' });
      const fil = [1, 2, 3, 4, 5].map(i => ({ id: 30100 + i, name: 'Filleul ' + i }));
      fil.forEach(f => byId.set(f.id, f)); children.set(norm('Florian PERREON'), fil);
      const s = (id, titre, start, guests) => ({ k: 'a', id, th: 'PARCOURS DECOUVERTE', title: titre, start, end: start, pilotes: '', guests, url: '#' });
      A.length = 0; E.length = 0; F.length = 0;
      A.push(s(1, 'Découverte métier visio', j(-150), [30101, 30102]),
             s(2, 'Atelier Démarrage', j(-60), [30103]),
             s(3, 'Atelier Démarrage', j(13), [30104]),
             s(4, 'Découverte métier visio', j(20), [30105]));          // DM seulement à venir : pas encore venu
      return { n: mmDmAssistes(MM_ORIGINE, todayIso).n, k: miKairos('dm4') };
    });
    expect(r).toEqual({ n: 4, k: true });
  });

  test('Mes objectifs : les deux lignes, avec le réalisé', async ({ page }) => {
    const erreurs = await ouvrir(page);
    const r = await page.evaluate(() => {
      MOI_ID = 20028; byId.set(20028, { id: 20028, name: 'Florian PERREON' }); A.length = 0; F.length = 0;
      MM_OBJ = { fsuiv_pmr: 12, fanim_dec: 3 };
      const el = document.createElement('div'); el.innerHTML = mmObjectifs();
      const lignes = [...el.querySelectorAll('tbody tr')].map(tr => tr.querySelector('td').textContent);
      const champs = [...el.querySelectorAll('[data-mmo^="fsuiv"],[data-mmo^="fanim"]')].map(i => i.dataset.mmo + '=' + i.value);
      return { lignes, champs };
    });
    expect(r.lignes.some(l => l.startsWith('Formations suivies') && l.includes('déjà 0 depuis le 1er août'))).toBe(true);
    expect(r.lignes.some(l => l.startsWith('Formations (co)animées'))).toBe(true);
    expect(r.champs).toEqual(['fsuiv_dec=', 'fsuiv_pmr=12', 'fanim_dec=3', 'fanim_pmr=']);
    expect(erreurs).toEqual([]);
  });
});

/* ------------------------------------------------------------------ */
test.describe('Objectifs FORMAN détaillés', () => {
  // 27/09/2026 : catalogue du réseau (cfg.objectifs) × mes déclarations (parcours.objectifs).
  // Jeu d'essai calqué sur la vraie réponse de /api/goal_finisheds : VALIDÉ, EN ATTENTE, REFUSÉ,
  // et un objectif déclaré deux fois (validé puis redéclaré en attente) qui doit rester validé.
  const poser = page => page.evaluate(() => {
    DATA = Object.assign(DATA || {}, { cfg: Object.assign((DATA && DATA.cfg) || {}, { objectifs: [
      [10, 'neoman', 'P', 'Cursus initial'], [11, 'neoman', 'P', 'Primo-liste de 500 noms'],
      [23, 'beman', 'P', 'VA équipe > 240 K€'], [24, 'beman', 'P', 'Autonome en R2'], [25, 'beman', 'P', '6 rendez-vous d’avance'],
      [26, 'beman', 'P', 'QCM compétences'], [27, 'beman', 'P', 'Une vente immobilière'],
      [36, 'adman', 'P', 'Qualification Manager'], [37, 'adman', 'P', 'Avoir co-animé 1 formation'],
      [47, 'man', 'M', 'Maintien : VA perso'] ] }) });
    PARCOURS = { statut: 'ROLE_BEMAN', etapes: { objectifs_beman: { n: 2, tot: 5 } }, objectifs: [
      [10, 'ok', '2026-04-22'], [11, 'ok', '2026-06-02'],
      [25, 'ok', '2026-08-30'], [27, 'ok', '2026-08-30'], [27, 'att', null],
      [26, 'att', null], [24, 'ref', null] ] };
    MOI_ID = 20028; byId.set(20028, { id: 20028, name: 'Florian PERREON' });
  });

  test('statut actuel par état, statut suivant et statuts passés', async ({ page }) => {
    const erreurs = await ouvrir(page);
    await poser(page);
    const r = await page.evaluate(() => {
      const el = document.createElement('div'); el.innerHTML = formanObjectifs();
      const cour = el.querySelector('.fo-cour');
      const groupes = [...cour.querySelectorAll('h3.fo-g')].map(h => h.textContent);
      const items = [...cour.querySelectorAll('.fo-it')].map(li => li.querySelector('.fo-e').textContent + ' | ' + li.querySelector('.fo-l').textContent);
      const det = [...el.querySelectorAll('details.fo-d summary')].map(s => s.textContent);
      const a = mmAuto(mmSemCour());
      return { titre: cour.querySelector('.fo-t').textContent, groupes, items, det, auto: [a.fn, a.ftot, a.fatt, a.faf, a.fattN] };
    });
    expect(r.titre).toContain('Statut actuel : BEMAN');
    expect(r.titre).toContain('passer ADMAN');
    expect(r.titre).toContain('2 / 5 validés · 1 en cours de validation · 1 refusé · 1 à faire');
    expect(r.groupes).toEqual(['À faire 1', 'En cours de validation 1', 'Refusés 1', 'Validés 2']);
    expect(r.items[0]).toBe('À faire | VA équipe > 240 K€');
    expect(r.items).toContain('Validé le 30/08/2026 | Une vente immobilière');   // validé puis redéclaré : reste validé
    expect(r.det[0]).toContain('Statut suivant : ADMAN — 2 objectifs');
    expect(r.det[1]).toContain('NEOMAN — 2 / 2 validés · terminé le 02/06/2026');
    expect(r.auto).toEqual([2, 5, 1, 2, ['QCM compétences']]);
    expect(erreurs).toEqual([]);
  });

  test('sans détail synchronisé : la liste reste lisible et le dit', async ({ page }) => {
    await ouvrir(page);
    await poser(page);
    const r = await page.evaluate(() => {
      delete PARCOURS.objectifs;
      const el = document.createElement('div'); el.innerHTML = formanObjectifs();
      return { txt: el.textContent, afaire: el.querySelectorAll('.fo-cour .fo-it.todo').length };
    });
    expect(r.txt).toContain('arrive à la prochaine mise à jour');
    expect(r.afaire).toBe(5);
  });

  test('Mes objectifs affiche le panneau', async ({ page }) => {
    const erreurs = await ouvrir(page);
    await poser(page);
    const n = await page.evaluate(() => { MM_OBJ = {}; const el = document.createElement('div'); el.innerHTML = mmObjectifs(); return el.querySelectorAll('.panel.fo .fo-it').length; });
    expect(n).toBeGreaterThan(0);
    expect(erreurs).toEqual([]);
  });
});

/* ------------------------------------------------------------------ */
test.describe('Parcours en missions', () => {
  // 28/09/2026 : contenu réel (copie de contenu_blocs.missions dans tests/missions.json).
  const MISSIONS = JSON.parse(lire('tests/missions.json'));
  const poser = (page, o = {}) => page.evaluate(({ missions, o }) => {
    document.getElementById('lock').style.display = 'none';
    document.getElementById('app').style.display = 'grid';
    window.__booted = true;
    CONTENU = { pages: { 'esp': { t: 'ESP', h: '' }, 'primo-liste': { t: 'Primo-liste', h: '' } }, nav: [], missions, reflexes: [{ t: 'Une étape à la fois', d: 'Aller bien.' }, { t: 'Posture d’offreur', d: 'Un cadeau.' }] };
    MOI_ID = 20028; byId.set(20028, { id: 20028, name: 'Test MOI' });
    A.length = 0; F.length = 0; R.length = 0; E.length = 0;
    PARCOURS = { statut: o.statut || 'ROLE_NEOMAN', etapes: o.etapes || {} };
    CHECK = o.check || {}; MIS = o.mis || {}; PORTES = o.portes || {}; A_VALIDER = o.aValider || [];
    MM_MUR = o.mur || []; MM_OBJ = o.obj || {};
    MI_CHOISIE = false; MI_OUVERTE = null;
    window.__rpc = [];
    SBUSER = { id: 'u1', email: 'moi@test.invalid' };
    SB = { rpc: async (nom, args) => { window.__rpc.push([nom, args]); return { data: nom === 'mes_portes' ? [] : [], error: null }; } };
    majParcours();
    showTab('parc'); curTab = 'parc';   // 03/11/2026 : le détail du parcours vit dans l'onglet Mon parcours
    return true;
  }, { missions: MISSIONS, o });
  const ok = { d: '2026-05-01' };

  // 21/10/2026 : les fiches s'ouvrent au fur et à mesure des missions
  test('accès progressif aux fiches : par mission, socle commun, statut réseau, admin', async ({ page }) => {
    await ouvrir(page);
    const etat = async (o) => { await poser(page, o); return page.evaluate(() => {
      ['creation-d-entreprise','organisation-drive','r1-trame-tips-conseils','assurance-vie-maitriser-et-vendre','obligations-du-cif','outils-prodemial']
        .forEach(s => { CONTENU.pages[s] = { t: s, h: '<p>Contenu de la fiche '+s+'.</p>' }; });
      const r = {}; Object.keys(CONTENU.pages).forEach(s => { r[s] = ficheAcces(s).ok; });
      r.raison = ficheAcces('creation-d-entreprise').raison || '';
      return r; }); };
    const neuf = await etat({});
    expect(neuf.esp).toBe(true);                         // 1.1 sans prérequis
    expect(neuf['organisation-drive']).toBe(true);       // 1.5 sans prérequis
    expect(neuf['outils-prodemial']).toBe(true);         // socle commun
    expect(neuf['creation-d-entreprise']).toBe(false);   // 1.3 attend l'Atelier Démarrage
    expect(neuf.raison).toContain('1.3');
    expect(neuf['r1-trame-tips-conseils']).toBe(false);
    expect(neuf['obligations-du-cif']).toBe(false);      // sans mission : avec la phase 3
    const ad = await etat({ etapes: { dm: ok, ad: ok } });
    expect(ad['creation-d-entreprise']).toBe(true);
    const beman = await etat({ statut: 'ROLE_BEMAN' });
    expect(beman['r1-trame-tips-conseils']).toBe(true);  // phases 1-2 d'office
    expect(beman['assurance-vie-maitriser-et-vendre']).toBe(false);
    const adman = await etat({ statut: 'ROLE_ADMAN' });
    expect(Object.values(adman).filter(v => v === false)).toEqual([]);
    await poser(page, {});
    const verrou = await page.evaluate(() => {
      CONTENU.pages['r1-trame-tips-conseils'] = { t: 'R1', h: '<p>SECRET</p>' };
      showPage('r1-trame-tips-conseils');
      const h = document.getElementById('psheetCard').innerHTML;
      EST_ADMIN = true; const admin = ficheAcces('r1-trame-tips-conseils').ok; EST_ADMIN = false;
      return { secret: h.includes('SECRET'), cadenas: h.includes('pas encore débloquée'), admin };
    });
    expect(verrou).toEqual({ secret: false, cadenas: true, admin: true });
  });

  // 05/11/2026 (règle Florian) : accès par rayon ; les fiches pas encore ouvertes ne s'affichent pas
  test('accès par rayon : départ / validation de la phase 1, fiches masquées et messages par section', async ({ page }) => {
    await ouvrir(page);
    const etat = async (o) => { await poser(page, o); return page.evaluate(() => {
      const P = { 'creation-d-entreprise':'Admin', 'obligations-du-cif':'Admin', 'esp':'Hab', 'post-examen':'Hab', 'organisation-drive':'Outils',
                  'primo-liste':'Pros', 'prise-de-r0':'Pros', 'r1-trame-tips-conseils':'RDV', 'assurance-vie-maitriser-et-vendre':'Prod' };
      Object.keys(P).forEach(s => { CONTENU.pages[s] = { t: s, h: '<p>Contenu '+s+'.</p>' }; });
      CONTENU.fiches = [
        { t:'Administratif & statut', pages:['creation-d-entreprise','obligations-du-cif'] },
        { t:'Habilitations & examens', pages:['esp','post-examen'] },
        { t:'Outils & organisation', pages:['organisation-drive'] },
        { t:'Prospection & mises en relation', pages:['primo-liste','prise-de-r0'] },
        { t:'Rendez-vous clients', pages:['r1-trame-tips-conseils'] },
        { t:'Produits & solutions', pages:['assurance-vie-maitriser-et-vendre'] } ];
      CONTENU.pages['passer-en-societe'] = { t:'passer-en-societe', h:'<p>x</p>' }; CONTENU.fiches[0].pages.push('passer-en-societe');
      CONTENU.fiches_acces = { debut_rayons:['Administratif & statut','Outils & organisation'], sauf:['obligations-du-cif'], debut:['esp','primo-liste'], adman:['passer-en-societe'] };
      const ok = {}; Object.keys(P).forEach(s => { ok[s] = ficheAcces(s).ok; });
      const societe = ficheAcces('passer-en-societe').ok;
      showTab('fiches'); curTab = 'fiches'; buildFiches();
      const secs = [...document.querySelectorAll('#fichesListe .ff-sec')].map(x => ({ t: x.querySelector('h3').textContent,
        cartes: [...x.querySelectorAll('.ff-card b')].map(b => b.textContent), msg: (x.querySelector('.ff-bientot')||{}).textContent || '',
        lien: !!x.querySelector('.ff-bientot a[href="#mon-parcours"]') }));
      return { ok, societe, secs, verrous: document.querySelectorAll('#fichesListe .ff-lock').length };
    }); };
    const neuf = await etat({});
    expect(neuf.ok).toEqual({ 'creation-d-entreprise':true, 'obligations-du-cif':false, esp:true, 'post-examen':false, 'organisation-drive':true,
      'primo-liste':true, 'prise-de-r0':false, 'r1-trame-tips-conseils':false, 'assurance-vie-maitriser-et-vendre':false });
    expect(neuf.verrous).toBe(0);                                         // aucune carte cadenas : masquées
    const sec = t => neuf.secs.find(x => x.t.startsWith(t));
    expect(sec('Administratif').cartes).toEqual(['creation-d-entreprise']);
    expect(sec('Administratif').msg).toContain('D’autres fiches t’attendent');
    expect(sec('Administratif').lien).toBe(true);
    expect(sec('Outils').msg).toBe('');
    expect(sec('Rendez-vous').cartes).toEqual([]);
    expect(sec('Rendez-vous').msg).toContain('Cette section s’ouvrira au fil de ton avancement');
    expect(sec('Rendez-vous').t).not.toMatch(/\d/);                       // pas de compteur sur une section fermée
    const beman = await etat({ statut: 'ROLE_BEMAN' });                   // phase 2 ouverte d'office
    expect(neuf.societe).toBe(false);
    expect(beman.societe).toBe(false);                                    // BEMAN : pas encore (05/11/2026)
    expect(beman.secs.find(x => x.t.startsWith('Administratif')).msg).toContain('D’autres fiches');
    expect(Object.values(beman.ok).every(Boolean)).toBe(true);
    const p2 = await etat({ statut: 'ROLE_BEMAN', portes: { porte2: { statut: 'validee' } } });
    expect(p2.societe).toBe(true);                                        // phase 2 validée par le parrain
    const adman = await etat({ statut: 'ROLE_ADMAN' });
    expect(adman.societe).toBe(true);
  });

  // 04/12/2026 (règle Florian) : « Passer en société » seulement avec la phase 4 « Objectif Galaxie »
  test('fiche réservée à la phase 4 (fiches_acces.galaxie) : point d’étape 2 seul ne suffit plus', async ({ page }) => {
    await ouvrir(page);
    const etat = async (o) => { await poser(page, o); return page.evaluate(() => {
      CONTENU.pages['passer-en-societe'] = { t: 'Passer en société', h: '<p>x</p>' };
      CONTENU.fiches = [{ t: 'Administratif & statut', pages: ['passer-en-societe'] }];
      CONTENU.fiches_acces = { debut_rayons: ['Administratif & statut'], debut: [], adman: ['passer-en-societe'], galaxie: ['passer-en-societe'] };
      const ph = CONTENU.missions.phases;
      if (!ph.some(p => p.porte && p.porte.id === 'porte3')) { const p3 = ph.find(p => p.id === 'p3') || ph[ph.length - 1]; p3.porte = { id: 'porte3', t: 'Passage ADMAN', v: 'auto', k: 'adman' }; }
      if (!ph.some(p => p.id === 'p4')) ph.push({ id: 'p4', n: 4, t: 'Objectif Galaxie', ouvre: ['porte2', 'porte3'], missions: [] });
      delete ph.find(p => p.id === 'p4').avenir;                        // en production, la phase 4 n'est plus « à venir »
      const a = ficheAcces('passer-en-societe');
      return { ok: a.ok, raison: a.raison || '' };
    }); };
    const neuf = await etat({});
    expect(neuf.ok).toBe(false);
    expect(neuf.raison).toContain('phase 4');
    const p2 = await etat({ statut: 'ROLE_BEMAN', portes: { porte2: { statut: 'validee' } } });
    expect(p2.ok).toBe(false);                                            // point d'étape 2 seul : non
    const adman = await etat({ statut: 'ROLE_ADMAN' });
    expect(adman.ok).toBe(true);                                          // phase 4 ouverte
  });

  test('carte d’une fiche débloquée : résumé de quelques mots et mission qui l’a débloquée', async ({ page }) => {
    await ouvrir(page);
    await poser(page, { etapes: { dm: ok, ad: ok } });
    const r = await page.evaluate(() => {
      CONTENU.pages['creation-d-entreprise'] = { t: 'Création d’entreprise', h: '<p>Vidéo tuto : https://exemple.invalid et la suite du contenu.</p>' };
      CONTENU.pages['outils-prodemial'] = { t: 'Outils Prodemial', h: '<p>Un long début de contenu qui ne doit pas apparaître.</p>' };
      CONTENU.fiches_resumes = { 'creation-d-entreprise': 'Créer son statut d’agent commercial : tuto vidéo, INPI, RSAC.' };
      showTab('fiches'); curTab = 'fiches';
      const carte = t => [...document.querySelectorAll('#fichesListe .ff-card')].find(c => c.querySelector('b').textContent === t);
      const c1 = carte('Création d’entreprise'), c2 = carte('Outils Prodemial');
      return { d1: c1.querySelector('.ff-d').textContent, o1: c1.querySelector('.ff-or').textContent, o2: c2.querySelector('.ff-or').textContent };
    });
    expect(r.d1).toBe('Créer son statut d’agent commercial : tuto vidéo, INPI, RSAC.');
    expect(r.o1).toBe('🔓 Débloquée avec la mission 1.3 · Créer mon entreprise');
    expect(r.o2).toBe('🔓 Ouverte dès le départ');
  });

  test('fiches débloquées : rien d’annoncé au premier passage, puis « nouvelles fiches » dans les actions', async ({ page }) => {
    await ouvrir(page);
    await poser(page, {});
    const r = await page.evaluate(() => {
      CONTENU.pages['creation-d-entreprise'] = { t: 'Création d’entreprise', h: '' };
      VU = {};
      const premier = fichesNouvelles().length;
      PARCOURS.etapes = { dm: { d: '2026-05-01' }, ad: { d: '2026-05-02' } };
      const apres = fichesNouvelles();
      fichesMarquerVues();
      return { premier, apres, ensuite: fichesNouvelles().length };
    });
    expect(r.premier).toBe(0);
    expect(r.apres).toContain('creation-d-entreprise');
    expect(r.ensuite).toBe(0);
  });

  test('le contenu tient debout : chaque prérequis désigne une mission ou une action qui existe', async ({ page }) => {
    const ids = new Set();
    MISSIONS.phases.forEach(ph => ph.missions.forEach(m => { ids.add(m.id); m.actions.forEach(a => ids.add(m.id + '/' + a.id)); }));
    const refs = [];
    const voir = l => (l || []).forEach(x => Array.isArray(x) ? voir(x) : refs.push(x));
    MISSIONS.phases.forEach(ph => { ph.missions.forEach(m => { voir(m.pre); m.actions.forEach(a => voir(a.pre)); }); if (ph.porte) voir(ph.porte.pre); });
    expect(refs.filter(r => !ids.has(r))).toEqual([]);
    expect(MISSIONS.phases.find(p => p.id === 'p2').missions.find(m => m.id === '2.5').t).toBe('Réussir mes capacités professionnelles');
    // 1.3 et 1.4 peuvent attendre : elles ne comptent pas pour la porte 1
    expect(MISSIONS.phases[0].porte.pre).not.toContain('1.3');
    expect(MISSIONS.phases[0].porte.pre).not.toContain('1.4');
  });

  test('nouveau venu : phase 1 ouverte, phases 2 et 3 fermées, rien ne se coche avant ses prérequis', async ({ page }) => {
    const erreurs = await ouvrir(page);
    await poser(page);
    const r = await page.evaluate(() => ({
      puces: [...document.querySelectorAll('.mi-chip')].map(b => b.classList.contains('ferme')),
      bac: document.querySelector('input[data-mia="1.2/bac"]').disabled,
      esp: document.querySelector('input[data-mia="1.1/esp"]').disabled,
      mail: document.querySelector('input[data-mia="1.5/mail"]').disabled,
      bl12: document.querySelector('[data-mi="1.2"] .mi-bl').textContent,
      porte: document.querySelector('.mi-porte .mi-e').textContent,
      prochaines: [...document.querySelectorAll('#homeActions .sact[data-mimis]')].map(x => x.dataset.mimis),
      suivantes: miProchaines(3).map(x => x.m.id),
    }));
    expect(r.puces).toEqual([false, true, true, true]);
    expect(r.bac).toBe(true);                       // attend la DM
    expect(r.esp).toBe(true);                       // attend les 3 jours
    expect(r.mail).toBe(false);                     // 1.5 n'a pas de prérequis
    expect(r.bl12).toContain('Découverte Métier');
    expect(r.porte).toContain('missions avant');
    expect(r.suivantes).toEqual(['1.1', '1.5']);    // 1.1 : la DM est la prochaine action ; 1.5 n'attend rien
    expect(r.prochaines).toEqual([]);               // 26/11/2026 : plus de redite dans « Mes actions de la semaine », le parcours est juste en dessous
    expect(erreurs).toEqual([]);
  });

  test('cocher : une date est gardée, décocher laisse une trace datée (fusion entre appareils)', async ({ page }) => {
    await ouvrir(page);
    await poser(page);
    await page.click('[data-mi="1.5"] summary');
    await page.check('input[data-mia="1.5/mail"]');
    const a = await page.evaluate(() => MIS['1.5/mail']);
    expect(a).toMatch(/^\d{4}-\d\d-\d\dT/);
    await page.uncheck('input[data-mia="1.5/mail"]');
    const b = await page.evaluate(() => MIS['1.5/mail']);
    expect(b.startsWith('!')).toBe(true);
    // un autre appareil a coché plus tard : sa valeur l'emporte ; une valeur plus ancienne est ignorée
    const r = await page.evaluate(async (b) => {
      const plusTard = new Date(Date.now() + 60000).toISOString(), plusTot = '2020-01-01T00:00:00.000Z';
      SB = { from: () => ({ select() { return this; }, maybeSingle: async () => ({ data: { donnees: { mis: { '1.5/mail': plusTard, '1.5/drive': plusTard, '1.2/bac': '!' + plusTot } } }, error: null }),
                            upsert: async () => ({ error: null }) }), rpc: async () => ({ data: [], error: null }) };
      MIS['1.2/bac'] = new Date().toISOString();
      await syncPull();
      return { mail: MIS['1.5/mail'] === plusTard, drive: !!MIS['1.5/drive'], bac: MIS['1.2/bac'][0] !== '!' };
    }, b);
    expect(r).toEqual({ mail: true, drive: true, bac: true });
  });

  // 28/09/2026 : cocher une case ne déplace rien. Jeu d'essai pessimiste : la case termine la mission 1.5,
  // qui sort alors de « Mes actions de la semaine » (bloc PLUS HAUT dans la page, qui rétrécit) ; une autre
  // mission (1.2) est dépliée et doit le rester ; aucune autre ne doit s'ouvrir.
  test('cocher une case : rien ne bouge à l’écran, les blocs dépliés restent dépliés', async ({ page }) => {
    await page.setViewportSize({ width: 1100, height: 700 });
    await ouvrir(page);
    await poser(page, { mis: { '1.5/mail': '2026-09-20T10:00:00.000Z', '1.5/drive': '2026-09-20T10:00:00.000Z' }, etapes: { dm: ok } });
    await page.evaluate(() => { document.getElementById('homeParcoursPanel').style.minHeight = '3000px'; });
    await page.click('[data-mi="1.5"] summary');
    await page.click('[data-mi="1.2"] summary');
    await page.evaluate(() => document.querySelector('input[data-mia="1.5/mega"]').scrollIntoView({ block: 'center' }));
    const avant = await page.evaluate(() => ({
      y: document.querySelector('input[data-mia="1.5/mega"]').closest('.mi-a').getBoundingClientRect().top,
      ouverts: [...document.querySelectorAll('details.mi[open]')].map(d => d.dataset.mi),
      prochaines: document.querySelectorAll('#homeActions .sact[data-mimis]').length }));
    await page.check('input[data-mia="1.5/mega"]');
    const apres = await page.evaluate(() => ({
      y: document.querySelector('input[data-mia="1.5/mega"]').closest('.mi-a').getBoundingClientRect().top,
      ouverts: [...document.querySelectorAll('details.mi[open]')].map(d => d.dataset.mi),
      prochaines: document.querySelectorAll('#homeActions .sact[data-mimis]').length,
      coche: document.querySelector('input[data-mia="1.5/mega"]').checked,
      etat: document.querySelector('[data-mi="1.5"] .mi-e').textContent }));
    expect(apres.coche).toBe(true);
    expect(apres.etat).toContain('Faite');
    expect(avant.prochaines + apres.prochaines).toBe(0);            // les missions ne sont plus reprises dans les actions de la semaine (26/11/2026)
    expect(Math.abs(apres.y - avant.y)).toBeLessThan(1);            // la case n'a pas bougé
    expect(apres.ouverts.sort()).toEqual(avant.ouverts.sort());      // mêmes blocs dépliés, pas un de plus
  });

  test('porte 1 : prête sans 1.3 ni 1.4, la demande part au parrain avec le résumé, puis s’ouvre', async ({ page }) => {
    const erreurs = await ouvrir(page);
    const quand = '2026-09-01T10:00:00.000Z';
    const mis = {}; ['1.1/esp', '1.2/bac', '1.2/bcbg', '1.2/bravo', '1.5/mail', '1.5/drive', '1.5/mega', '1.6/primo', '1.7/commande'].forEach(k => mis[k] = quand);
    await poser(page, { mis, etapes: { dm: ok, ad: ok, trois_jours: ok, formation_reservee: ok } });
    const avant = await page.evaluate(() => ({ e: document.querySelector('.mi-porte .mi-e').textContent, btn: !!document.querySelector('[data-miporte="porte1"]'),
      carte: [...document.querySelectorAll('#homeActions .sact[data-act^="porte-"]')].length }));
    expect(avant).toEqual({ e: 'Prêt', btn: true, carte: 1 });
    await page.click('[data-miporte="porte1"]');
    await page.waitForTimeout(50);
    const dem = await page.evaluate(() => window.__rpc.find(x => x[0] === 'porte_demander'));
    expect(dem[1].p_porte).toBe('porte1');
    expect(dem[1].p_resume.map(x => x.id)).toEqual(['1.1', '1.2', '1.5', '1.6', '1.7']);
    // validée par le parrain : les phases 2 et 3 s'ouvrent ensemble, la 4 reste fermée
    const apres = await page.evaluate(() => { PORTES = { porte1: { statut: 'validee', traite_nom: 'Parrain Test', traite_le: '2026-09-02T08:00:00Z' } }; majParcours();
      return { puces: [...document.querySelectorAll('.mi-chip')].map(b => b.classList.contains('ferme')), rythme: !!document.querySelector('[data-mia]') }; });
    expect(apres.puces).toEqual([false, false, false, true]);
    await page.click('.mi-chip[data-miph="p2"]');
    expect(await page.isDisabled('input[data-mia="2.2/rythme"]')).toBe(false);
    expect(await page.isDisabled('input[data-mia="2.3/r1"]')).toBe(true);       // après 2.2
    expect(erreurs).toEqual([]);
  });

  test('membre déjà BEMAN : portes 1 et 2 ouvertes d’office, la 4 attend le passage ADMAN', async ({ page }) => {
    await ouvrir(page);
    await poser(page, { statut: 'ROLE_BEMAN' });
    const r = await page.evaluate(() => [...document.querySelectorAll('.mi-chip')].map(b => b.classList.contains('ferme')));
    expect(r).toEqual([false, false, false, true]);
    const r2 = await page.evaluate(() => { PARCOURS.statut = 'ROLE_ADMAN'; majParcours(); return [...document.querySelectorAll('.mi-chip')].map(b => b.classList.contains('ferme')); });
    expect(r2).toEqual([false, false, false, false]);
  });

  test('reprise de l’ancien parcours : les cases cochées passent sur les nouvelles actions', async ({ page }) => {
    await ouvrir(page);
    await poser(page, { check: { '0-0-3': true, '1-1-0': true, '1-0-4': true, '0-2-1': true } });
    const r = await page.evaluate(() => ({ esp: MIS['1.1/esp'], primo: MIS['1.6/primo'], qcm: MIS['2.5/qcm_ass'], mig: MIS._mig,
      n: Object.keys(MIS).filter(k => k !== '_mig').length }));
    expect(r.esp.startsWith('~')).toBe(true);
    expect(r.primo.startsWith('~')).toBe(true);
    expect(r.qcm.startsWith('~')).toBe(true);
    expect(r.n).toBe(3);                            // un réflexe coché ne devient rien
    expect(r.mig).toBe(1);
  });

  test('validations Kairos : 4 semaines de mail manager, gardées même si la série casse', async ({ page }) => {
    await ouvrir(page);
    await poser(page, { mur: [{ membre_id: 20028, serie: 4 }], portes: { porte1: { statut: 'validee' } } });
    const a = await page.evaluate(() => { const t = misTrouve('2.1/mm4'); return { ok: miAction(t.m, t.a).ok, mis: !!MIS['2.1/mm4'] }; });
    expect(a).toEqual({ ok: true, mis: true });
    const b = await page.evaluate(() => { MM_MUR = [{ membre_id: 20028, serie: 0 }]; majParcours(); const t = misTrouve('2.1/mm4'); return miAction(t.m, t.a).ok; });
    expect(b).toBe(true);
  });

  // 18/10/2026 : 2.9 « Formation Développement équipe niveau 1 » est relevée par le réseau (étape dev_n1)
  test('2.9 : la formation Développement équipe N1 se valide toute seule, une ancienne case cochée reste acquise', async ({ page }) => {
    await ouvrir(page);
    await poser(page, { etapes: { dev_n1: ok } });
    const a = await page.evaluate(() => { const t = misTrouve('2.9/dev1'); const e = miAction(t.m, t.a); return { v: t.a.v, ok: e.ok, src: e.src }; });
    expect(a).toEqual({ v: 'auto', ok: true, src: 'reseau' });
    await poser(page, { mis: { '2.9/dev1': '2026-09-20T10:00:00.000Z' } });
    const b = await page.evaluate(() => { const t = misTrouve('2.9/dev1'); const e = miAction(t.m, t.a); return { ok: e.ok, src: e.src }; });
    expect(b).toEqual({ ok: true, src: 'moi' });
    await poser(page);
    const c = await page.evaluate(() => { const t = misTrouve('2.9/dev1'); return miAction(t.m, t.a).ok; });
    expect(c).toBe(false);
  });

  // 19/10/2026 : une demande d'accès retrouve sa fiche même accentuée différemment, invités compris
  test('demandes d’accès : suggestion de fiche sans accents, invité·e compris', async ({ page }) => {
    await ouvrir(page);
    const r = await page.evaluate(() => {
      M.push({ id: 99901, name: 'Anais Testard', nn: norm('Anais Testard'), nm: 'x@y.fr', date: todayIso });
      const h = demSuggestions({ nom: 'Anaïs TESTÂRD', email: 'testarda@gmail.com' });
      return { h, invite: !ADH.has(99901) };
    });
    expect(r.h).toContain('data-fiche="Anais Testard · #99901"');
    expect(r.h).toContain('invité·e');
  });

  // 21/10/2026 : une validation Kairos garde ce qui l'a déclenchée, affiché sous la case
  test('validation « formation co-animée » : la séance qui l’a déclenchée est gardée et affichée', async ({ page }) => {
    await ouvrir(page);
    await poser(page, {});
    const r = await page.evaluate(() => {
      const t = misTrouve('3.7/coanim');
      const avant = miAction(t.m, t.a).ok;
      A.push({ k:'a', id: 7777, th: '', title: 'Atelier Démarrage', start: '2026-10-03', end: '2026-10-03', pilotes: 'Pierre X, Test MOI', guests: [] });
      majParcours();
      return { avant, apres: miAction(t.m, t.a).ok, preuve: miPreuveDe('3.7/coanim'), html: miActionHtml(t.ph, t.m, t.a) };
    });
    expect(r.avant).toBe(false);
    expect(r.apres).toBe(true);
    expect(r.preuve).toBe('Atelier Démarrage du 03/10/2026');
    expect(r.html).toContain('Atelier Démarrage du 03/10/2026');
  });

  // 21/10/2026 : Admin → Activité
  test('Admin → Activité : vue d’ensemble, tableau trié, missions par phase et détail', async ({ page }) => {
    const erreurs = await ouvrir(page);
    await poser(page, {});
    const r = await page.evaluate(() => {
      EST_ADMIN = true;
      const auj = todayIso, sem = mmSemCour();
      const brut = [
        { membre_id: 30001, nom: 'Alice Active', emails: ['a@x.invalid'], premier: '2026-09-01T10:00:00Z', dernier_acces: new Date().toISOString(),
          jours: [auj, vAddDays(auj, -2), vAddDays(auj, -20)], parcours: { statut: 'ROLE_NEOMAN', etapes: { dm: { d: '2026-05-01' }, ad: { d: '2026-05-02' } } },
          mis: { '1.5/mail': '2026-10-01T10:00:00Z' }, ffav: { 'esp': '2026-10-01T10:00:00Z', 'x': '!2026-10-02T10:00:00Z' }, portes: {},
          mm: [{ s: vAddDays(sem, -7), st: 'publie' }, { s: sem, st: 'publie' }], mm_participe: true, mm_objectifs: true,
          enregistrements: 3, regles: 2, regles_actives: 1, alertes: 4, retours: 1,
          usage: [{ j: auj, t: 'fiche', c: 'esp', n: 2, d: new Date().toISOString() }, { j: auj, t: 'onglet', c: 'fiches', n: 1, d: new Date().toISOString() }, { j: auj, t: 'simu', c: 'assurance-vie', n: 1, d: new Date().toISOString() }, { j: auj, t: 'simu', c: 'courrier:attestation-hebergement', n: 1, d: new Date().toISOString() }] },
        { membre_id: 30002, nom: 'Bob Dormeur', emails: ['b@x.invalid'], premier: '2026-08-01T10:00:00Z', dernier_acces: '2026-08-02T10:00:00Z',
          jours: [], parcours: null, mis: {}, ffav: {}, portes: {}, mm: [], enregistrements: 0, regles: 0, regles_actives: 0, alertes: 0, retours: 0, usage: [] },
      ];
      ACT = brut.map(x => Object.assign(x, { _c: actCalc(x) }));
      showTab('admin'); showAdminSub('act');
      const noms = () => [...document.querySelectorAll('.act-tbl tr.act-l b')].map(b => b.textContent);
      const ordre = noms();
      document.querySelector('.act-tbl tr.act-l').click();
      const det = document.querySelector('.act-det');
      const liens = [...det.querySelectorAll('.act-u a.act-lien')].map(a => a.getAttribute('href') + ' ' + a.textContent);
      const a = ACT[0]._c;
      document.getElementById('actF').value = 'inactifs'; document.getElementById('actF').dispatchEvent(new Event('input'));
      return { ordre, inactifs: noms(), det: !!det && det.textContent.includes('Phase 1'), serie: a.serie, mmPub: a.mmPub, favs: a.favs.length,
               liens, lu: a.fiches.length, j30: a.j30, p1: a.phases[0], vue: document.getElementById('actVue').textContent };
    });
    expect(r.ordre).toEqual(['Alice Active', 'Bob Dormeur']);   // tri par dernier accès décroissant
    expect(r.inactifs).toEqual(['Bob Dormeur']);
    expect(r.det).toBe(true);
    // « Dernières ouvertures » : chaque entrée est un lien vers ce qui a été ouvert (01/11/2026)
    expect(r.liens).toEqual(expect.arrayContaining([expect.stringMatching(/^#p\/esp 📄 /), '#fiches-pratiques 🗂 Fiches pratiques',
      expect.stringMatching(/^#ressources\?outil=assurance-vie 🧮 /), expect.stringMatching(/^#ressources\?s=courriers&modele=attestation-hebergement ✉️ Attestation/)]));
    expect(r.serie).toBe(2);
    expect(r.mmPub).toBe(2);
    expect(r.favs).toBe(1);
    expect(r.lu).toBe(1);
    expect(r.j30).toBe(3);
    expect(r.p1.n).toBe(1);
    expect(r.vue).toContain('actifs cette semaine');
    expect(erreurs).toEqual([]);
  });

  test('parrain : la demande s’affiche en haut de l’accueil, « Pas encore » exige un mot', async ({ page }) => {
    const erreurs = await ouvrir(page);
    await poser(page, { statut: 'ROLE_BEMAN', aValider: [{ membre_id: 20521, nom: 'Filleule Test', porte: 'porte1', demande_le: '2026-09-27T10:00:00Z', resume: [{ id: '1.1', t: 'Cursus', d: '2026-09-01' }] }] });
    const r = await page.evaluate(() => {
      showTab('home'); curTab = 'home';
      const home = document.getElementById('v-home');
      const visibles = [...home.children].filter(c => !c.hidden).map(c => c.id);
      return { rang: visibles.indexOf('homePortes'), texte: document.getElementById('homePortes').textContent };
    });
    expect(r.rang).toBe(0);                          // aucune alerte : c'est le premier bloc
    expect(r.texte).toContain('Filleule Test');
    expect(r.texte).toContain('Point d’étape 1');
    expect(r.texte).not.toMatch(/porte/i);   // le mot « porte » n'apparaît plus à l'écran (28/09/2026)
    await page.click('[data-mirev="0"]');
    expect(await page.textContent('#homePortes .alr-err')).toContain('Dis en un mot');
    expect(await page.evaluate(() => window.__rpc.filter(x => x[0] === 'porte_traiter').length)).toBe(0);
    await page.click('[data-mival="0"]');
    await page.waitForTimeout(50);
    const t = await page.evaluate(() => window.__rpc.find(x => x[0] === 'porte_traiter')[1]);
    expect(t).toEqual({ p_membre: 20521, p_porte: 'porte1', p_ok: true, p_mot: '' });
    expect(erreurs).toEqual([]);
  });

  test('sans contenu « missions », l’ancien parcours reste affiché', async ({ page }) => {
    await ouvrir(page);
    const r = await page.evaluate(() => { CONTENU = { pages: {}, parcours: [{ n: 1, t: 'Fondations', etapes: [{ t: 'Étape A', check: ['a1'] }] }] };
      return typeof misData === 'function' && misData() === null; });
    expect(r).toBe(true);
  });
});

test.describe('Ma lignée — parcours des filleuls', () => {
  // 27/09/2026 : le parrain voit, en lecture seule, ce que chaque filleul a coché (manuel ou auto)
  // et ce qu'il lui reste à faire. Données du filleul : RPC lignee_parcours (mis, anciennes cases, portes).
  const MISSIONS = JSON.parse(lire('tests/missions.json'));
  const poser = (page) => page.evaluate((missions) => {
    document.getElementById('lock').style.display = 'none';
    document.getElementById('app').style.display = 'grid';
    window.__booted = true;
    CONTENU = { pages: {}, nav: [], missions, reflexes: [] };
    MOI_ID = 20028; byId.set(20028, { id: 20028, name: 'Moi Test', parrain: 'Aucun' });
    byId.set(103, { id: 103, name: 'Chloe Martin', parrain: 'Aline' });
    PARCOURS = { statut: 'ROLE_BEMAN', etapes: {} };
    MIS = { _mig: 1, '1.5/mail': '2026-09-01T08:00:00.000Z' };
    PORTES = {};
    DATA = { adhDates: {} };
    ADH.clear(); [101, 102, 103].forEach(i => ADH.add(i));
    A.length = 0; R.length = 0; F.length = 0; E.length = 0;
    // Chloe a co-animé un atelier passé : validation Kairos constatée sur les données du réseau
    A.push({ k: 'a', id: 9, th: 'X', title: 'Atelier X', start: vAddDays(todayIso, -20), end: vAddDays(todayIso, -20), pilotes: 'Chloe Martin', guests: [] });
    LIG = {
      liste: [
        { membre_id: 103, nom: 'Chloe Martin', niveau: 2, parrain_id: 101, connecte: true, participe: true, parcours: { statut: 'ROLE_NEOMAN', etapes: {} } },
        { membre_id: 101, nom: 'Aline Durand', niveau: 1, parrain_id: 20028, connecte: true, participe: true,
          parcours: { statut: 'ROLE_NEOMAN', etapes: { dm: { d: '2026-06-02' }, ad: { d: '2026-06-20' }, trois_jours: { d: '2026-07-10' } } } },
        { membre_id: 102, nom: 'Bea Hors', niveau: 1, parrain_id: 20028, connecte: false, participe: true, parcours: null },
        { membre_id: 104, nom: 'Zed Invite', niveau: 1, parrain_id: 20028, connecte: false, participe: true, parcours: null },
      ],
      mm: {}, moi: [], vict: [], bravos: {}, parcOk: true,
      parc: {
        101: { membre_id: 101, mis: { _mig: 1, '1.1/esp': '2026-09-10T10:00:00.000Z', '1.2/bac': '2026-09-12T10:00:00.000Z', '1.2/bcbg': '!2026-09-13T10:00:00.000Z' },
               anciennes: {}, mis_maj: '2026-09-13T10:00:00Z',
               portes: { porte1: { statut: 'demandee', demande_le: '2026-09-20T09:00:00Z' } } },
        103: { membre_id: 103, mis: {}, anciennes: { '0-1-2': true }, mis_maj: '2026-08-01T10:00:00Z', portes: {} },
      },
    };
    LIG_SUB = 'parc'; LIG_PORTEE = ''; LIG_PARC_OUV = new Set();
    document.querySelectorAll('[data-v="lig"]').forEach(x => x.hidden = false);
    showTab('lig'); buildLig();
    return true;
  }, MISSIONS);
  const action = (page, id, cle) => page.evaluate(({ id, cle }) => {
    const [m, a] = cle.split('/');
    const li = [...document.querySelectorAll('details.lp[data-lp="' + id + '"] details.lp-m')]
      .find(d => d.querySelector('.mi-n').textContent === m);
    const l = [...li.querySelectorAll('.lp-a')];
    const t = CONTENU.missions.phases.flatMap(p => p.missions).find(x => x.id === m).actions.findIndex(x => x.id === a);
    const el = l[t];
    return { ok: el.classList.contains('ok'), info: el.querySelector('.mi-ai').textContent, src: el.querySelector('.mi-v').textContent };
  }, { id, cle });

  test('ce que le filleul a coché, ce qui est automatique et ce qui reste, sans toucher à mon parcours', async ({ page }) => {
    const erreurs = await ouvrir(page);
    await poser(page);
    const r = await page.evaluate(() => ({
      onglet: document.querySelector('#ligSub button.on').dataset.s,
      slug: SLUG_LIG['parcours'],
      ordre: [...document.querySelectorAll('details.lp')].map(d => +d.dataset.lp),
      tagAline: document.querySelector('details.lp[data-lp="101"] .lg-sig').textContent,
      sans: document.querySelector('#ligCorps').textContent.includes('Pas encore sur Kairos (1)'),
      invite: document.querySelector('#ligCorps').textContent.includes('Zed Invite'),
      ou: document.querySelector('details.lp[data-lp="101"] .lp-c').textContent,
      avenir: document.querySelector('details.lp[data-lp="101"] .lp-ph.fut').textContent,
      porte1: document.querySelector('details.lp[data-lp="101"] .lp-po').textContent,
      moi: MOI_ID, mesCases: Object.keys(MIS).sort(), statut: monStatut(),
    }));
    expect(r.onglet).toBe('parc');
    expect(r.slug).toBe('parc');
    expect(r.ordre).toEqual([101, 103]);                 // point d'étape en attente d'abord
    expect(r.tagAline).toContain('Point d’étape 1 en attente de validation');
    expect(r.sans).toBe(true);
    expect(r.invite).toBe(false);                        // non adhérent : absent
    expect(r.ou).toContain('Phase 1');
    expect(r.avenir).toContain('à venir');
    expect(r.porte1).toContain('en attente de validation');
    // mon contexte est intact après le rendu
    expect(r.moi).toBe(20028);
    expect(r.mesCases).toEqual(['1.5/mail', '_mig']);
    expect(r.statut).toBe('BEMAN');

    const esp = await action(page, 101, '1.1/esp');
    expect(esp).toEqual({ ok: true, info: expect.stringContaining('coché le'), src: 'Coché par Aline' });
    const dm = await action(page, 101, '1.1/dm');
    expect(dm.ok).toBe(true); expect(dm.src).toBe('Auto · réseau'); expect(dm.info).toContain('relevé le');
    const bcbg = await action(page, 101, '1.2/bcbg');         // décochée : reste à faire
    expect(bcbg).toEqual({ ok: false, info: 'à faire', src: 'À cocher par Aline' });
    const mail = await action(page, 101, '1.5/mail');         // coché chez moi, pas chez elle
    expect(mail.ok).toBe(false);
    expect(erreurs).toEqual([]);
  });

  test('filleul pas encore reconnecté : anciennes cases reprises, validations Kairos constatées', async ({ page }) => {
    await ouvrir(page);
    await poser(page);
    const mail = await action(page, 103, '1.5/mail');
    expect(mail).toEqual({ ok: true, info: 'coché (ancien parcours)', src: 'Coché par Chloe' });
    const co = await action(page, 103, '3.7/coanim');
    expect(co.ok).toBe(true); expect(co.src).toBe('Auto · Kairos');
    const note = await page.evaluate(() => document.querySelector('details.lp[data-lp="103"] .lp-d > .mi-ai').textContent);
    expect(note).toContain('pas encore reconnecté');
    // Aline, elle, n'a pas co-animé
    expect((await action(page, 101, '3.7/coanim')).ok).toBe(false);
  });

  test('filleuls directs seulement, et une fiche ouverte le reste quand on change de filtre', async ({ page }) => {
    await ouvrir(page);
    await poser(page);
    await page.click('details.lp[data-lp="101"] > summary');
    await page.click('#ligCorps [data-ligp="directs"]');
    const r = await page.evaluate(() => ({
      ids: [...document.querySelectorAll('details.lp')].map(d => +d.dataset.lp),
      ouverte: document.querySelector('details.lp[data-lp="101"]').open,
    }));
    expect(r.ids).toEqual([101]);
    expect(r.ouverte).toBe(true);
  });

  test('mon propre parcours dit que ma lignée le voit', async ({ page }) => {
    await ouvrir(page);
    await poser(page);
    const t = await page.evaluate(() => { majParcours(); return document.querySelector('#homeParcoursPanel .mi-vis').textContent; });
    expect(t).toContain('Ma lignée → Parcours');
  });
});

/* ------------------------------------------------------------------ */
test.describe('Veille — une news ne s’affiche qu’une fois (28/09/2026)', () => {
  test('une brève qui reprend une alerte, un sujet ou une autre brève est retirée', async ({ page }) => {
    await ouvrir(page);
    const r = await page.evaluate(() => {
      const ed = { du: '2026-09-21', au: '2026-09-27', items: {
        metier: { sujet: { t: 'Baromètre 2026 du marché des CGP : 92 % de confiance', r: '55 % envisagent une opération de rapprochement ou de croissance externe, 77 % de cabinets de une à deux personnes.' },
          breves: [{ t: 'Croissance externe : une majorité de cabinets ouverts à un rapprochement', r: 'Selon le baromètre, 55 % des CGP envisagent une opération de rapprochement ou de croissance externe ; 77 % de cabinets de une à deux personnes.' },
                   { t: 'ORIAS : 7 712 CIF enregistrés, en hausse de 9,3 %', r: 'Le rapport annuel de l’ORIAS recense 7 712 conseillers.' }] },
        clients: { sujet: { t: 'Épargne réglementée : léger sursaut en août', r: 'Le Livret A a collecté 460 M€.' },
          breves: [{ t: 'Conjoint collaborateur : bascule obligatoire avant le 31 décembre 2026', r: 'Les conjoints collaborateurs déclarés avant 2022 doivent opter.' }] },
        fisca: { sujet: { t: 'Niches fiscales : 460 dispositifs', r: '' },
          breves: [{ t: 'Fin du statut de conjoint collaborateur au 31 décembre 2026', r: 'Les conjoints ayant opté avant 2022 doivent basculer.' }] },
        marches: { sujet: { t: 'Le CAC 40 met fin à six semaines de baisse', r: '' },
          breves: [{ t: 'Spread OAT-Bund record à 1,10 point, OAT 10 ans à 4,65 %', r: '' }] } } };
      const alertes = [{ t: 'Nouveau record du spread OAT-Bund à 1,10 point', r: 'OAT 10 ans à 4,65 %.' }];
      const e = vSansDoublons(ed, alertes);
      const html = vEditionHtml(e);
      return { metier: e.items.metier.breves.map(b => b.t), clients: e.items.clients.breves.length,
               fisca: e.items.fisca.breves.length, marches: e.items.marches.breves.length, accents: html.includes('Épargne réglementée') };
    });
    expect(r.metier, 'la brève qui redit le sujet part, l’autre reste').toEqual(['ORIAS : 7 712 CIF enregistrés, en hausse de 9,3 %']);
    expect(r.fisca + r.clients, 'conjoint collaborateur une seule fois').toBe(1);
    expect(r.marches, 'la brève qui redit l’alerte de la semaine part').toBe(0);
    expect(r.accents, 'les accents passent tels quels').toBe(true);
  });
});

test.describe('Veille — affichage « brief » (proposition A, 28/09/2026)', () => {
  test('une ligne par thème, impact en une phrase, détail et brèves repliés', async ({ page }) => {
    await ouvrir(page);
    const r = await page.evaluate(() => {
      document.getElementById('lock').style.display = 'none';
      document.getElementById('app').style.display = 'grid';
      VEILLE = { maj: '2026-09-28T02:20', breaking: [], editions: [{ du: '2026-09-21', au: '2026-09-27', items: {
        produits: { sujet: { t: 'SCPI : les parts en attente de retrait refluent de 31 %', r: 'Résumé long du sujet.',
            i: 'C’est le bon moment pour un audit de liquidité, ligne par ligne. Une SCPI qui collecte n’est pas forcément liquide.',
            src: [{ t: 'ASPIM', u: 'https://www.aspim.fr/' }] },
          breves: [{ t: 'OPCI : la décollecte s’atténue', r: 'Au S1 2026, 337 M€ de décollecte nette.', i: 'Vérifier la poche immobilière. Et le reste.', u: 'https://x.fr', s: 'ASPIM' },
                   { t: 'Dette privée en UC', r: 'Lancement d’une UC.', i: 'Devoir d’explication renforcé.', u: '', s: '' }] } } }] };
      buildVeille(); showTab('veille');
      const rows = [...document.querySelectorAll('#veilleLast details.vrow')];
      const off = document.querySelectorAll('#veilleLast .vrow.off').length;
      const p = rows[0];
      return { n: rows.length, off, ouvert: p.open, titre: p.querySelector('.vtt b').textContent,
               imp: p.querySelector('summary .vimp1').textContent, nb: p.querySelector('.vnb').textContent,
               breves: p.querySelectorAll('details.vbrv').length, sources: p.querySelectorAll('.vdet .vsrc').length,
               hauteur: document.getElementById('veilleLast').getBoundingClientRect().height };
    });
    expect(r.n, 'seul le thème publié est cliquable').toBe(1);
    expect(r.off, 'les quatre autres thèmes sont signalés vides').toBe(4);
    expect(r.ouvert, 'replié par défaut').toBe(false);
    expect(r.titre).toBe('SCPI : les parts en attente de retrait refluent de 31 %');
    expect(r.imp, 'la première phrase seulement').toBe('→ C’est le bon moment pour un audit de liquidité, ligne par ligne.');
    expect(r.nb).toBe('+2');
    expect(r.breves).toBe(2);
    expect(r.sources).toBeGreaterThan(0);
    expect(r.hauteur, 'replié, ça tient sur un écran').toBeLessThan(700);
  });

  // 03/12/2026 (règle Florian) : l'essentiel = quelques points actés, lisibles par quelqu'un qui ne fait pas de veille ;
  // alertes seulement sur l'acté et la dernière ligne droite ; les textes en cours passent sous « Pour aller plus loin ».
  test('l’essentiel ne montre que l’acté (+ une action avant échéance), les projets vont dans « Textes en cours » (03/12/2026)', async ({ page }) => {
    const erreurs = await ouvrir(page);
    const r = await page.evaluate(() => {
      document.getElementById('lock').style.display = 'none';
      document.getElementById('app').style.display = 'grid';
      const frise = [{ l: 'Dépôt', s: 'ok', d: '01/10' }, { l: 'Assemblée', s: 'rejet', d: '04/11' }, { l: 'Sénat', s: 'cours' }, { l: 'Vote définitif', s: 'avenir' }];
      const gen = { sujet: { t: 'CAC 40 : semaine de baisse', r: 'Résumé.', i: 'Rassure tes clients. Et la suite.', src: [] }, breves: [] };
      const hier = vAddDays(todayIso, -3);
      VEILLE = { maj: '2026-11-30T04:10', editions: [{ du: '2026-11-23', au: '2026-11-29', items: { marches: gen,
        essentiel: { sujet: {}, breves: [
          { t: 'Déficit foncier : le décret est <publié>', eff: 'en vigueur depuis le 21/11', r: 'Journal officiel du 20/11.', i: 'Applicable dès maintenant. Vérifie les DPE.', rub: 'produits', st: 'acte', u: 'https://x.fr', s: 'JO' },
          { t: 'Assurance vie : verser avant le 31/12', ech: '31/12', r: 'Abattement en débat.', i: 'Cale les gros versements avant fin d’année.', rub: 'produits', st: 'discussion', dossier: 'plf-av', et: frise, pe: 'Vote le 9/12' },
          { t: 'LMNP : plafonnement des amortissements', r: 'Ancien format.', i: 'Rien n’est voté.', rub: 'produits', st: 'discussion', dossier: 'plf-lmnp', et: frise },
          { t: 'Partenaire : nouveau support référencé', r: 'Détail.', i: 'À regarder.', rub: 'partenaires', st: 'info' },
          { t: 'Quatrième point de trop', r: 'Détail.', i: 'Ignoré.', rub: 'produits', st: 'acte' }] } } },
        { du: '2026-11-16', au: '2026-11-22', items: { marches: gen } }],
        breaking: [
          { d: todayIso, axe: 'fisca', t: 'PASS 2027 publié au Journal officiel', eff: 'applicable au 01/01/2027', r: 'Arrêté du 18/11.', i: 'Plafond PER TNS : jusqu’à 90 465 €. Détail.', prio: true, rub: 'produits', st: 'acte' },
          { d: todayIso, axe: 'fisca', t: 'Bailleur privé : la commission mixte échoue', r: 'Pas de texte commun.', i: 'Ne promets rien.', prio: true, rub: 'produits', st: 'discussion', dossier: 'bailleur', et: frise, pe: 'Nouvelle lecture' },
          { d: hier, axe: 'fisca', t: 'Denormandie prorogé au Sénat', r: 'Vote.', i: 'Piste.', prio: true, rub: 'produits', st: 'discussion', dossier: 'denormandie', et: frise },
          { d: '2026-01-05', axe: 'fisca', t: 'Vieux texte oublié', r: '.', i: '.', prio: true, rub: 'produits', st: 'projet', dossier: 'vieux' },
          { d: todayIso, axe: 'marches', t: 'Nasdaq : forte baisse', r: 'Séance du jour.', i: 'Pas d’arbitrage dans l’urgence.', prio: false }] };
      buildVeille(); showTab('veille');
      const E = document.getElementById('veilleEss'), pts = [...E.querySelectorAll('details.vp')];
      const ess = { visible: !E.hidden, titres: pts.map(d => d.querySelector('.vp-t b').textContent),
        icones: pts.map(d => d.querySelector('.vp-ic').textContent), nouv: pts[0].querySelector('.vp-tag.nouv') ? pts[0].querySelector('.vp-tag.nouv').textContent : '',
        eff: pts[0].querySelector('.vp-eff').textContent, faire: pts[0].querySelector('.vp-do').textContent,
        ech: pts[2].querySelector('.vp-tag.ech').textContent, frises: E.querySelectorAll('.vfr').length, ouvert: pts.some(d => d.open),
        titreEsc: pts[1].querySelector('.vp-t b').innerHTML, badge: E.querySelector('.badge-lig').textContent };
      const G = document.querySelector('#veilleLast details.vgen');
      const gen2 = { ouvert: G.open, resume: G.querySelector('summary').textContent,
        suivis: [...G.querySelectorAll('.vsuiv details.vess .vtt b')].map(b => b.textContent),
        frise: G.querySelectorAll('.vsuiv .vfr').length, friseRepliee: G.querySelectorAll('.vsuiv summary .vfr').length,
        ligne: G.querySelector('.vsuiv .vsl-m').textContent, autres: G.querySelectorAll('.vbk').length,
        lignes: G.querySelectorAll('details.vrow').length, bloc: document.getElementById('veilleBreak').hidden };
      window.__booted = true; try { buildActions(); } catch (e) {}
      const txt = document.body.textContent;
      const action = { ess: txt.includes('Lire l’essentiel de la veille'), alerte: txt.includes('Lire la nouveauté actée de la semaine') };
      buildSearchIndex();
      const idx = { ess: SIDX.filter(x => x.g === 'Veille' && x.ic === '⭐').length, suivi: SIDX.filter(x => x.g === 'Veille' && x.ic === '📋').length };
      // semaine calme : ni acté ni alerte
      VEILLE.editions[0].items.essentiel.breves = []; VEILLE.breaking = VEILLE.breaking.filter(b => b.st !== 'acte');
      buildVeille();
      const calme = document.getElementById('veilleEss').textContent;
      return { ess, gen2, action, idx, calme };
    });
    expect(erreurs).toEqual([]);
    expect(r.ess.visible).toBe(true);
    // l'alerte actée d'abord, puis 3 points de l'édition au plus ; le texte en discussion sans échéance n'y est pas
    expect(r.ess.titres).toEqual(['PASS 2027 publié au Journal officiel', 'Déficit foncier : le décret est <publié>', 'Assurance vie : verser avant le 31/12', 'Partenaire : nouveau support référencé']);
    expect(r.ess.icones).toEqual(['✅', '✅', '⏳', '🆕']);
    expect(r.ess.nouv).toContain('Nouveau');
    expect(r.ess.eff).toBe('applicable au 01/01/2027');
    expect(r.ess.faire, 'deux lignes : la première phrase de « ce que tu en fais »').toBe('→ Plafond PER TNS : jusqu’à 90 465 €.');
    expect(r.ess.ech).toBe('À faire avant le 31/12 · pas encore voté');
    expect(r.ess.frises, 'pas de frise dans l’essentiel').toBe(0);
    expect(r.ess.ouvert).toBe(false);
    expect(r.ess.titreEsc).toBe('Déficit foncier : le décret est &lt;publié&gt;');
    expect(r.ess.badge).toBe('4 points');
    expect(r.gen2.ouvert).toBe(false);
    expect(r.gen2.resume).toContain('Pour aller plus loin');
    expect(r.gen2.resume).toContain('3 textes en cours');
    // un dossier par ligne, le plus récent d'abord ; un texte sans nouvelle depuis 45 jours est sorti
    expect(r.gen2.suivis).toEqual(['Bailleur privé : la commission mixte échoue', 'Denormandie prorogé au Sénat', 'LMNP : plafonnement des amortissements']);
    expect(r.gen2.frise).toBe(3);
    expect(r.gen2.friseRepliee, 'une ligne par texte : la frise ne s’ouvre qu’au clic').toBe(0);
    expect(r.gen2.ligne).toBe('⏳ Sénat  →  prochaine étape : Nouvelle lecture');
    expect(r.gen2.autres, 'l’ancienne alerte marchés sans statut reste dans « Pour aller plus loin »').toBe(1);
    expect(r.gen2.lignes).toBe(1);
    expect(r.gen2.bloc).toBe(true);
    expect(r.action).toEqual({ ess: true, alerte: true });
    expect(r.idx.ess).toBe(4);
    expect(r.calme).toContain('Rien de nouveau cette semaine qui change ta pratique');
  });
});

/* ------------------------------------------------------------------ */
test.describe('Fiches pratiques (20/10/2026)', () => {
  const contenu = () => {
    CONTENU = Object.assign(CONTENU || {}, {
      pages: {
        'cumuler-chomage-are': { t: 'Cumuler chômage (ARE) et micro-entreprise', i: '🧭', n: 2, h: '<p>Beaucoup d’entre nous démarrent l’activité en étant indemnisés par France Travail.</p>' },
        'relances': { t: 'Relances & templates : prospects sans réponse', i: '🔁', n: 3, h: '<p>Tu as fait un R0 et plus de nouvelles : voici le process de la lignée.</p><pre>Salut [Prénom], j’ai essayé de te joindre</pre>' },
        'examens-qcm': { t: 'Examens QCM', i: '🎓', n: 4, h: '<ol><li>Utiliser <a href="https://zoom.us/join">https://zoom.us/join</a> dans Chrome et pas l’application Zoom.</li></ol>' },
        'orpheline': { t: 'Fiche sans rayon', i: '', n: 9, h: '<p>Une fiche que personne n’a encore rangée dans un rayon.</p>' },
      },
      fiches: [
        { t: 'Administratif & statut', i: '🧾', pages: ['cumuler-chomage-are'] },
        { t: 'Prospection & mises en relation', i: '📞', pages: ['relances', 'inexistante'] },
        { t: 'Habilitations & examens', i: '🎓', pages: ['examens-qcm'] },
      ],
    });
  };
  test('rayons par thème, fiche non rangée dans « Autres fiches », description sans adresse web', async ({ page }) => {
    const erreurs = await ouvrir(page);
    const r = await page.evaluate((f) => {
      eval('(' + f + ')')();
      showTab('fiches'); curTab = 'fiches';
      return {
        rayons: [...document.querySelectorAll('#fichesListe .ff-sec h3')].map(h => h.firstChild.textContent.trim()),
        cartes: document.querySelectorAll('#fichesListe .ff-card').length,
        desc: [...document.querySelectorAll('#fichesListe .ff-d')].map(d => d.textContent),
        menu: !!document.querySelector('#side [data-v="fiches"]'),
      };
    }, contenu.toString());
    expect(r.menu).toBe(true);
    expect(r.rayons).toEqual(['🧾 Administratif & statut', '📞 Prospection & mises en relation', '🎓 Habilitations & examens', '📄 Autres fiches']);
    expect(r.cartes).toBe(4);
    expect(r.desc.join(' ')).not.toContain('https://');
    expect(r.desc).toContain('Utiliser dans Chrome et pas l’application Zoom.');
    expect(erreurs).toEqual([]);
  });
  test('fiche préconisée par la lignée : fond et étiquette dans la liste et la recherche, étiquette sur la fiche, ancienne adresse conservée (26/11/2026)', async ({ page }) => {
    const erreurs = await ouvrir(page);
    const r = await page.evaluate(async (f) => {
      eval('(' + f + ')')();
      showTab('fiches'); curTab = 'fiches';
      const sans = document.querySelectorAll('#fichesListe .ff-preco, #fichesListe .ff-pre').length;
      CONTENU.fiches_preco = { l: { relances: 'Préconisée par <la> lignée' }, alias: { 'ancienne-adresse': 'relances', 'vers-rien': 'inexistante' } };
      buildFiches();
      const cartes = [...document.querySelectorAll('#fichesListe .ff-card.ff-preco')];
      const liste = { n: cartes.length, titre: cartes[0].querySelector('b').textContent, pre: cartes[0].querySelector('.ff-pre').innerHTML, avant: cartes[0].querySelector('.ff-tx').firstElementChild.className,
        fond: getComputedStyle(cartes[0]).backgroundColor !== getComputedStyle(document.querySelector('#fichesListe .ff-card:not(.ff-preco)')).backgroundColor };
      const q = document.getElementById('fichesQ'); q.value = 'relances'; q.dispatchEvent(new Event('input'));
      const cherche = document.querySelectorAll('#fichesListe .ff-card.ff-preco').length;
      q.value = ''; q.dispatchEvent(new Event('input'));
      location.hash = '#p/ancienne-adresse'; routeHash(); await new Promise(r => setTimeout(r, 120));
      const fiche = { ouverte: document.getElementById('psheet').classList.contains('on'), h1: document.querySelector('#psheetCard h1').textContent, pre: (document.querySelector('#psheetCard .ps-preco') || {}).textContent };
      closePage();
      location.hash = '#p/examens-qcm'; routeHash(); await new Promise(r => setTimeout(r, 120));
      const autre = !!document.querySelector('#psheetCard .ps-preco');
      return { sans, liste, cherche, fiche, autre, rien: psCible('#p/vers-rien').slug, nom: sgNomBloc('fiches_preco') };
    }, contenu.toString());
    expect(erreurs).toEqual([]);
    expect(r.sans).toBe(0);                                          // sans bloc en base : rien ne change
    expect(r.liste.n).toBe(1);
    expect(r.liste.titre).toBe('Relances & templates : prospects sans réponse');
    expect(r.liste.pre).toBe('⭐ Préconisée par &lt;la&gt; lignée');   // texte de la base échappé
    expect(r.liste.avant).toBe('ff-pre');                            // l'étiquette précède le titre
    expect(r.liste.fond).toBe(true);
    expect(r.cherche).toBe(1);
    expect(r.fiche.ouverte).toBe(true);                              // un lien partagé avant le renommage ouvre toujours la fiche
    expect(r.fiche.h1).toContain('Relances & templates');
    expect(r.fiche.pre).toBe('⭐ Préconisée par <la> lignée');
    expect(r.autre).toBe(false);
    expect(r.rien).toBe('vers-rien');                                // un alias vers une fiche absente est ignoré
    expect(r.nom).toBe('Fiches mises en avant');
  });
  test('recherche sans accents dans le titre et le contenu, puis favoris ★', async ({ page }) => {
    await ouvrir(page);
    const r = await page.evaluate((f) => {
      eval('(' + f + ')')();
      showTab('fiches'); curTab = 'fiches';
      const q = document.getElementById('fichesQ');
      const chercher = v => { q.value = v; q.dispatchEvent(new Event('input')); return [...document.querySelectorAll('#fichesListe .ff-card b')].map(b => b.textContent); };
      const are = chercher('chomage');            // titre accentué
      const corps = chercher('essaye joindre');   // contenu d'un modèle (« essayé »)
      const rien = chercher('zzzz');
      chercher('');
      document.querySelector('[data-ffav="relances"]').click();
      document.querySelector('#fichesChips [data-ff="fav"]').click();
      const favs = [...document.querySelectorAll('#fichesListe .ff-card b')].map(b => b.textContent);
      return { are, corps, rien, favs, stocke: ffavOn('relances'), etat: !!etatLocal().ffav.relances };
    }, contenu.toString());
    expect(r.are).toEqual(['Cumuler chômage (ARE) et micro-entreprise']);
    expect(r.corps).toEqual(['Relances & templates : prospects sans réponse']);
    expect(r.rien).toEqual([]);
    expect(r.favs).toEqual(['Relances & templates : prospects sans réponse']);
    expect(r.stocke).toBe(true);
    expect(r.etat).toBe(true);
  });
});

/* ------------------------------------------------------------------ */
test.describe('Éditeur de contenu (TipTap, 21/10/2026)', () => {
  const PAGE_TYPE = '<div class="callout c-green_bg"><span class="ico">💡</span><div><p><b>Gras</b> et <i>italique</i>, <span class="c-red">rouge</span>, <u>souligné</u>.</p></div></div>'
    + '<h2>Titre</h2><p class="note">Une note.</p><ul><li>Un</li><li>Deux <a href="#p/esp" class="plink">ESP</a></li></ul><ol><li>Premier</li></ol>'
    + '<details class="h2"><summary><b>Section</b></summary><div class="dbody"><p>Contenu replié</p></div></details>'
    + '<div class="tpl"><button class="copy" type="button">Copier</button><pre>Bonjour [Prénom],\nligne 2 <span class="c-red">[à compléter]</span></pre></div>'
    + '<div class="tbl"><table><tbody><tr><th>Colonne</th><th>B</th></tr><tr><td>x<br>y</td><td><a href="https://exemple.invalid" target="_blank" rel="noopener">lien</a></td></tr></tbody></table></div>'
    + '<blockquote><p>Citation</p></blockquote><div class="obj-goals"><div><b>Objectif</b> interne</div></div><div id="objTrain"></div><hr><p class="video">▶️ <a href="https://youtu.be/x" target="_blank" rel="noopener">Vidéo</a></p>';
  test('une fiche existante est restituée à l’identique, blocs Kairos compris', async ({ page }) => {
    const erreurs = await ouvrir(page);
    const r = await page.evaluate(async (html) => {
      const K = await edCharger(); edCreer(K);
      ED.commands.setContent(html, false);
      const sortie = edSortie(ED.getHTML());
      return { pb: edFidele(html, sortie), sortie };
    }, PAGE_TYPE);
    expect(r.pb).toEqual([]);
    for (const f of ['class="callout c-green_bg"', '<span class="ico">💡</span>', '<span class="c-red">rouge</span>', 'class="note"', 'href="#p/esp"', 'class="plink"',
                     '<details class="h2"><summary><b>Section</b></summary><div class="dbody">', '<div class="tpl"><button class="copy" type="button">Copier</button><pre>Bonjour [Prénom],\nligne 2 <span class="c-red">[à compléter]</span></pre></div>',
                     '<div class="tbl"><table>', 'target="_blank"', '<div class="obj-goals">', '<div id="objTrain"></div>', '<p class="video">']) expect(r.sortie).toContain(f);
    expect(r.sortie).not.toContain('contenteditable');
    expect(erreurs).toEqual([]);
  });
  test('insertion des blocs : encadré, section, modèle, tableau, lien vers une fiche ; annuler', async ({ page }) => {
    await ouvrir(page);
    const r = await page.evaluate(async () => {
      const K = await edCharger(); edCreer(K);
      ED.commands.setContent('<p>Texte</p>', false);
      ED.commands.selectAll();
      ED.chain().focus().wrapIn('encadre', { couleur:'orange', ico:'⚠️' }).run();
      ED.commands.insertContentAt(ED.state.doc.content.size, '<p>Après</p>');
      ED.commands.focus('end');
      await edAction('section'); await edAction('modele'); await edAction('tableau');
      const h = edSortie(ED.getHTML());
      ED.chain().focus().undo().run();
      const apres = edSortie(ED.getHTML());
      return { h, defait: !apres.includes('class="tbl"') };
    });
    expect(r.h).toContain('<div class="callout c-orange_bg"><span class="ico">⚠️</span><div><p>Texte</p></div></div>');
    expect(r.h).toContain('<details class="h2"><summary>Titre de la section</summary><div class="dbody">');
    expect(r.h).toContain('<div class="tpl"><button class="copy" type="button">Copier</button><pre>');
    expect(r.h).toContain('<div class="tbl"><table');
    expect(r.defait).toBe(true);
  });
  test('coller depuis Word : structure gardée, styles et classes retirés', async ({ page }) => {
    await ouvrir(page);
    const r = await page.evaluate(async () => {
      const K = await edCharger(); edCreer(K);
      ED.commands.setContent('<p></p>', false);
      const f = ED.view.someProp('transformPastedHTML');
      const propre = f('<p class="MsoNormal" style="color:red"><b>Gras</b> <span class="c-red" style="font-size:20px">x</span></p><ul><li class="MsoList">A</li></ul>');
      return propre;
    });
    expect(r).not.toContain('Mso');
    expect(r).not.toContain('style=');
    expect(r).toContain('<b>Gras</b>');
    expect(r).toContain('<li>A</li>');
  });
});

test.describe('Réglages de la fiche (21/10/2026)', () => {
  test('rayon, groupe, missions, résumé et accès : seuls les blocs modifiés changent', async ({ page }) => {
    await ouvrir(page);
    const r = await page.evaluate(() => {
      const B = {
        fiches: [{ t: 'Administratif', i: '🧾', pages: ['a', 'x'] }, { t: 'Produits', i: '💶', pages: ['b'] }],
        fiches_resumes: { x: 'ancien résumé' },
        fiches_acces: { socle: ['s'], phase: {} },
        missions: { phases: [{ id: 'p1', n: 1, t: 'P1', missions: [{ id: '1.1', t: 'Un', pages: ['x'] }, { id: '1.2', t: 'Deux', pages: [] }] }, { id: 'p4', n: 4, avenir: true, missions: [] }] },
        nav: [{ t: 'Phase 1 — Fondations', groupes: [{ t: 'Démarrer', pages: ['x'] }, { t: 'Admin', pages: [] }] }],
      };
      REG = B; regAfficher('x');
      const e0 = regEtat(B, 'x');
      const inchange = regAppliquer(B, 'x').ch.size;
      document.getElementById('regRayon').value = '1';
      document.getElementById('regGroupe').value = '0/1';
      document.getElementById('regResume').value = 'Nouveau résumé';
      document.querySelector('.regMis[value="1.1"]').checked = false;
      document.querySelector('.regMis[value="1.2"]').checked = true;
      document.querySelector('input[name="regAcces"][value="socle"]').checked = true;
      const { N, ch } = regAppliquer(B, 'x');
      return { e0, inchange, ch: [...ch].sort(), N, B };
    });
    expect(r.e0).toEqual({ resume: 'ancien résumé', rayon: '0', groupe: '0/0', missions: ['1.1'], socle: false, phase: '' });
    expect(r.inchange).toBe(0);                                   // rien touché : aucun bloc réécrit
    expect(r.ch).toEqual(['fiches', 'fiches_acces', 'fiches_resumes', 'missions', 'nav']);
    expect(r.N.fiches[0].pages).toEqual(['a']);
    expect(r.N.fiches[1].pages).toEqual(['b', 'x']);
    expect(r.N.nav[0].groupes[1].pages).toEqual(['x']);
    expect(r.N.missions.phases[0].missions[0].pages).toEqual([]);
    expect(r.N.missions.phases[0].missions[1].pages).toEqual(['x']);
    expect(r.N.fiches_resumes.x).toBe('Nouveau résumé');
    expect(r.N.fiches_acces.socle).toEqual(['s', 'x']);
    expect(r.B.fiches[0].pages).toEqual(['a', 'x']);              // l'original n'est pas modifié
  });
  test('adresse d’une nouvelle fiche : sans accents ni espaces', async ({ page }) => {
    await ouvrir(page);
    expect(await page.evaluate(() => regSlug('Girardin industriel : l’essentiel !'))).toBe('girardin-industriel-l-essentiel');
  });
});

test.describe('Éditeurs visuels des blocs (21/10/2026)', () => {
  const ouvrirBloc = async (page, cle, val) => {
    await ouvrir(page);
    await page.evaluate(([cle, val]) => {
      const z = document.querySelector('.cnt-blocs'); document.body.prepend(z); z.style.cssText = 'position:relative;z-index:99999;background:#fff;padding:10px';
      blOuvrir(cle, val);
    }, [cle, val]);
  };
  test('parcours en missions : formulaire, saisie, ajout, déplacement, suppression', async ({ page }) => {
    const M = { phases: [{ id: 'p1', n: 1, t: 'Fondations', c: 'blue', missions: [
      { id: '1.1', t: 'Un', pre: [], pages: [], actions: [{ id: 'a', t: 'Case A', v: 'moi' }] },
      { id: '1.2', t: 'Deux', pre: ['1.1'], pages: [], actions: [] }] }], autre: { garde: 1 } };
    await ouvrirBloc(page, 'missions', M);
    await expect(page.locator('#blVisuel')).toBeVisible();
    await expect(page.locator('#blTitre')).toHaveText('Parcours en missions');
    await expect(page.locator('#blBascule')).toBeVisible();
    // titre de phase saisi
    await page.locator('#blEdit details.bl-it').first().locator(':scope>summary').click();
    const titre = page.locator('#blEdit input[data-p=\'["phases",0,"t"]\']');
    await titre.fill('Les fondations');
    expect(await page.evaluate(() => BL.val.phases[0].t)).toBe('Les fondations');
    await expect(page.locator('#blEdit details.bl-it').first().locator(':scope>summary .bl-tt')).toHaveText('Phase 1 — Les fondations');
    // prérequis « a | b »
    const r = await page.evaluate(() => blRefsLire('2.4, 2.6/post_ass | 2.6/post_iob'));
    expect(r).toEqual(['2.4', ['2.6/post_ass', '2.6/post_iob']]);
    // ajouter une mission, monter, supprimer
    await page.evaluate(() => {
      document.querySelector('#blEdit [data-blop="ajout"][data-bll=\'["phases",0,"missions"]\']').click();
    });
    expect(await page.evaluate(() => BL.val.phases[0].missions.length)).toBe(3);
    await page.evaluate(() => document.querySelector('#blEdit [data-blop="haut"][data-bll=\'["phases",0,"missions"]\'][data-i="1"]').click());
    expect(await page.evaluate(() => BL.val.phases[0].missions.map(m => m.id))).toEqual(['1.2', '1.1', '']);
    page.once('dialog', d => d.accept());
    await page.evaluate(() => document.querySelector('#blEdit [data-blop="sup"][data-bll=\'["phases",0,"missions"]\'][data-i="2"]').click());
    expect(await page.evaluate(() => BL.val.phases[0].missions.length)).toBe(2);
    // ce qui n'est pas décrit est conservé, l'original n'est pas touché
    expect(await page.evaluate(() => BL.val.autre)).toEqual({ garde: 1 });
    expect(M.phases[0].t).toBe('Fondations');
    expect(await page.evaluate(() => BL.sale)).toBe(true);
  });
  test('case automatique : le choix fait apparaître la règle', async ({ page }) => {
    await ouvrirBloc(page, 'missions', { phases: [{ id: 'p1', n: 1, missions: [{ id: '1.1', t: 'Un', actions: [{ id: 'a', t: 'A', v: 'moi' }] }] }] });
    await page.evaluate(() => { BL.ouverts.add('[0]'); BL.ouverts.add('["phases",0]'); BL.ouverts.add('["phases",0,"missions",0]'); BL.ouverts.add('["phases",0,"missions",0,"actions",0]'); blRendre(); });
    const auto = '#blEdit select[data-p=\'["phases",0,"missions",0,"actions",0,"auto"]\']';
    await expect(page.locator(auto)).toHaveCount(0);
    await page.locator('#blEdit select[data-p=\'["phases",0,"missions",0,"actions",0,"v"]\']').selectOption('auto');
    await expect(page.locator(auto)).toHaveCount(1);
    await page.locator(auto).selectOption('dev_n1');
    expect(await page.evaluate(() => BL.val.phases[0].missions[0].actions[0])).toMatchObject({ v: 'auto', auto: 'dev_n1' });
  });
  test('contrôles : doublons bloquants, prérequis introuvables et cases sans règle signalés', async ({ page }) => {
    await ouvrirBloc(page, 'missions', { phases: [{ id: 'p1', n: 1, missions: [
      { id: '1.1', t: 'Un', pre: ['9.9'], actions: [{ id: 'a', t: 'A', v: 'auto' }, { id: 'a', t: 'B', v: 'moi' }] },
      { id: '1.1', t: 'Bis', actions: [] }] }] });
    const c = await page.evaluate(() => blControles());
    expect(c.err.join(' ')).toContain('Numéro de mission en double : 1.1');
    expect(c.err.join(' ')).toContain('identifiant de case en double « a »');
    expect(c.av.join(' ')).toContain('prérequis « 9.9 » introuvable');
    expect(c.av.join(' ')).toContain('sans règle');
  });
  test('FAQ : réponse en HTML avec aperçu, bascule JSON aller-retour', async ({ page }) => {
    await ouvrirBloc(page, 'faq', [{ q: 'Combien ?', th: 'Argent', a: '<p>Peu</p>' }]);
    await expect(page.locator('#blTitre')).toHaveText('Questions fréquentes');
    await page.locator('#blEdit details.bl-it summary').first().click();
    await page.locator('#blEdit textarea[data-p=\'[0,"a"]\']').fill('<p><b>Beaucoup</b></p>');
    await expect(page.locator('#blEdit .bl-ap b')).toHaveText('Beaucoup');
    await page.locator('#blBascule').click();
    await expect(page.locator('#cntBlocEdit')).toBeVisible();
    await expect(page.locator('#blVisuel')).toBeHidden();
    const j = JSON.parse(await page.locator('#cntBlocJson').inputValue());
    expect(j[0].a).toBe('<p><b>Beaucoup</b></p>');
    j[0].q = 'Combien ça coûte ?';
    await page.locator('#cntBlocJson').fill(JSON.stringify(j));
    await page.locator('#blBascule').click();
    await expect(page.locator('#blVisuel')).toBeVisible();
    expect(await page.evaluate(() => BL.val[0].q)).toBe('Combien ça coûte ?');
  });
  test('FAQ publiée (case seule) et bloc sans formulaire → JSON', async ({ page }) => {
    await ouvrirBloc(page, 'faqPubliee', false);
    await page.locator('#blEdit input[type=checkbox]').check();
    expect(await page.evaluate(() => BL.val)).toBe(true);
    await page.evaluate(() => blOuvrir('version', { n: 3 }));
    await expect(page.locator('#blVisuel')).toBeHidden();
    await expect(page.locator('#cntBlocEdit')).toBeVisible();
  });
  test('rayons : ajout d’une fiche depuis la liste', async ({ page }) => {
    await ouvrirBloc(page, 'fiches', [{ i: '🧾', t: 'Admin', pages: [] }]);
    const slug = await page.evaluate(() => { if(!CONTENU) CONTENU = {}; CONTENU.pages = CONTENU.pages || {}; CONTENU.pages['fiche-test'] = { t: 'Fiche test' }; blRendre(); return 'fiche-test'; });
    await page.locator('#blEdit details.bl-it summary').first().click();
    await page.locator('#blEdit select[data-blajout]').selectOption(slug);
    expect(await page.evaluate(() => BL.val[0].pages)).toEqual([slug]);
    await expect(page.locator('#blEdit .bl-pg')).toHaveCount(1);
  });
});

test.describe('Historique, brouillon et conflit (21/10/2026)', () => {
  // Faux Supabase en mémoire : contenu_pages, contenu_versions, contenu_blocs, contenu_blocs_versions
  const poserSB = (page, T) => page.evaluate((T) => {
    window.__T = T;
    const q = (t) => {
      const st = { f: [], op: 'select', v: null };
      const rows = () => (window.__T[t] || []).filter(r => st.f.every(([k, v]) => r[k] === v));
      const fin = async () => {
        if (st.op === 'update') { const l = rows(); l.forEach(r => { Object.assign(r, st.v, { maj: 'M' + (++window.__T.n), par: 'moi@x.fr' }); }); return { data: l.map(r => ({ ...r })), error: null }; }
        if (st.op === 'insert') { (window.__T[t] = window.__T[t] || []).push({ ...st.v, maj: 'M' + (++window.__T.n) }); return { data: null, error: null }; }
        return { data: rows().map(r => ({ ...r })), error: null };
      };
      const o = { select() { return o; }, eq(k, v) { st.f.push([k, v]); return o; }, order() { return o; }, limit() { return o; },
        update(v) { st.op = 'update'; st.v = v; return o; }, insert(v) { st.op = 'insert'; st.v = v; return fin(); },
        maybeSingle: async () => { const r = await fin(); return { data: r.data[0] || null, error: null }; }, then: (a, b) => fin().then(a, b) };
      return o;
    };
    SB = { from: q, rpc: async () => ({ data: null, error: null }) }; SBUSER = { id: 'u', email: 'moi@x.fr' };
    try { Object.keys(localStorage).filter(k => k.startsWith('kairos-brouillon:')).forEach(k => localStorage.removeItem(k)); } catch (e) {}
    const z = document.querySelector('#cntEdit').closest('.adm-panel, section, div[id]') || document.querySelector('#cntEdit').parentElement;
    const box = document.getElementById('cntEdit').parentElement; document.body.prepend(box); box.style.cssText = 'position:relative;z-index:1;background:#fff;padding:10px';
  }, T);
  const T0 = () => ({ n: 10,
    contenu_pages: [{ slug: 'esp', titre: 'ESP', icone: '🎓', html: '<p>Bonjour tout le monde</p><p>Ligne stable</p>', ordre: null, maj: 'M1', par: 'remi.d@x.fr' }],
    contenu_versions: [{ id: 7, slug: 'esp', titre: 'ESP', icone: '🎓', html: '<p>Bonjour le monde</p><p>Ligne stable</p><p>Ancienne fin</p>', par: 'florian.perreon@x.fr', mise_le: '2026-10-01T10:00:00Z', remplacee_le: '2026-10-05T10:00:00Z' },
      { id: 8, slug: 'vieille', titre: 'Vieille fiche', icone: '📄', html: '<p>x</p>', motif: 'suppression', remplacee_le: '2026-10-06T10:00:00Z' }],
    contenu_blocs: [{ cle: 'reflexes', valeur: [{ t: 'Un', d: 'a' }], maj: 'B1', par: null }],
    contenu_blocs_versions: [{ id: 3, cle: 'reflexes', valeur: [{ t: 'Zéro', d: 'a' }], remplacee_le: '2026-10-02T10:00:00Z' }] });

  test('différences : lignes et mots, portions identiques repliées', async ({ page }) => {
    await ouvrir(page);
    const r = await page.evaluate(() => {
      const a = hiLignes('<h2>Titre</h2><p>Le chat dort</p><ul><li>Un</li><li>Deux</li></ul><div class="tpl"><button class="copy">Copier</button><pre>Salut\nToi</pre></div>');
      const d = hiDiff(['a', 'Le chat dort', 'b'], ['a', 'Le chien dort', 'b', 'c']);
      const long = hiDiff([...'abcdefghijkl'].map(String), [...'abcdefghijkX'].map(String));
      return { a, d, rien: hiDiff(['x'], ['x']).html, pli: long.html.includes('lignes identiques') };
    });
    expect(r.a).toEqual(['Titre', 'Le chat dort', 'Un', 'Deux', 'Salut', 'Toi']);
    expect(r.d.plus).toBe(2); expect(r.d.moins).toBe(1);
    expect(r.d.html).toContain('<del>chat</del>'); expect(r.d.html).toContain('<ins>chien</ins>');
    expect(r.rien).toContain('Aucune différence');
    expect(r.pli).toBe(true);
  });

  test('historique d’une fiche : liste, auteur, différences, aperçu, restauration', async ({ page }) => {
    await ouvrir(page);
    await poserSB(page, T0());
    await page.evaluate(async () => { CNT_PAGES = [{ slug: 'esp', titre: 'ESP' }]; await cntOuvrir('esp'); });
    await expect(page.locator('#cntHist')).toContainText('par Remi D');
    await page.locator('#cntHistBtn').click();
    await expect(page.locator('#hiFond')).toBeVisible();
    await expect(page.locator('.hi-v')).toHaveCount(3);        // éditeur, en ligne, une version (la fiche supprimée n'est pas mélangée)
    await expect(page.locator('.hi-v.on')).toContainText('Version du');
    await expect(page.locator('.hi-v.on small')).toContainText('Florian Perreon');
    await expect(page.locator('.hi-diff ins')).toContainText(['tout']);
    await expect(page.locator('.hi-diff .hd-moins').last()).toContainText('Ancienne fin');
    await page.locator('[data-hivue="apercu"]').click();
    await expect(page.locator('.hi-apercu')).toContainText('Ancienne fin');
    await page.locator('[data-hi="restaurer"]').click();
    await expect(page.locator('#hiFond')).toHaveCount(0);
    expect(await page.evaluate(() => cntHtmlCourant())).toContain('Ancienne fin');
    expect(await page.evaluate(() => CNT_SALE)).toBe(true);
  });

  test('brouillon automatique : gardé, proposé à la réouverture, jeté après enregistrement', async ({ page }) => {
    await ouvrir(page);
    await poserSB(page, T0());
    await page.evaluate(async () => { CNT_PAGES = [{ slug: 'esp', titre: 'ESP' }]; await cntOuvrir('esp'); });
    await page.evaluate(() => { cntMode('code'); cntEl('cntHtml').value = '<p>Brouillon en cours</p>'; CNT_SALE = true; brTic(); });
    expect(await page.evaluate(() => brLire('page:esp').h)).toBe('<p>Brouillon en cours</p>');
    // on « recharge » : la fiche se rouvre sans les modifications, le bandeau propose le brouillon
    await page.evaluate(async () => { CNT_SALE = false; CNT_SLUG = null; await cntOuvrir('esp'); });
    await expect(page.locator('#cntBrouillon')).toBeVisible();
    await expect(page.locator('#cntBrouillon')).toContainText('Brouillon non enregistré');
    await page.locator('#cntBrouillon [data-br="reprendre"]').click();
    expect(await page.evaluate(() => cntHtmlCourant())).toContain('Brouillon en cours');
    await expect(page.locator('#cntBrouillon')).toBeHidden();
    await page.evaluate(() => { REG = null; window.regEnregistrer = async () => {}; });
    await page.evaluate(() => cntEnregistrer());
    await expect.poll(() => page.evaluate(() => brLire('page:esp'))).toBeNull();
    expect(await page.evaluate(() => window.__T.contenu_pages[0].html)).toContain('Brouillon en cours');
  });

  test('conflit : quelqu’un a enregistré depuis l’ouverture → alerte, annuler ne publie rien', async ({ page }) => {
    await ouvrir(page);
    await poserSB(page, T0());
    await page.evaluate(async () => { CNT_PAGES = [{ slug: 'esp', titre: 'ESP' }]; await cntOuvrir('esp'); window.regEnregistrer = async () => {}; });
    await page.evaluate(() => { const p = window.__T.contenu_pages[0]; p.maj = 'M99'; p.par = 'justine.b@x.fr'; p.html = '<p>Version de Justine</p>'; });
    await page.evaluate(() => { cntMode('code'); cntEl('cntHtml').value = '<p>Ma version</p>'; CNT_SALE = true; window.__p = cntEnregistrer(); });
    await expect(page.locator('.hi-conf')).toContainText('Justine B');
    await page.locator('[data-hc="annuler"]').click();
    await page.evaluate(() => window.__p);
    expect(await page.evaluate(() => window.__T.contenu_pages[0].html)).toBe('<p>Version de Justine</p>');
    await expect(page.locator('#cntMsg')).toContainText('annulé');
    // on enregistre quand même
    await page.evaluate(() => { window.__p = cntEnregistrer(); });
    await page.locator('[data-hc="ecraser"]').click();
    await page.evaluate(() => window.__p);
    expect(await page.evaluate(() => window.__T.contenu_pages[0].html)).toBe('<p>Ma version</p>');
    // juste après mon enregistrement, plus d'alerte
    await page.evaluate(() => { CNT_SALE = true; window.__p = cntEnregistrer(); });
    await page.evaluate(() => window.__p);
    await expect(page.locator('.hi-conf')).toHaveCount(0);
  });

  test('blocs : historique, brouillon et conflit', async ({ page }) => {
    await ouvrir(page);
    await poserSB(page, T0());
    await page.evaluate(() => { const z = document.querySelector('.cnt-blocs'); document.body.prepend(z); });
    await page.evaluate(() => cntOuvrirBloc('reflexes'));
    await expect(page.locator('#blHistBtn')).toBeVisible();
    await page.locator('#blHistBtn').click();
    await expect(page.locator('.hi-v')).toHaveCount(3);
    await expect(page.locator('.hi-diff')).toContainText('Zéro');
    await page.locator('.hi-x').click();
    await page.evaluate(() => { BL.val[0].t = 'Deux'; BL.sale = true; brTic(); });
    expect(await page.evaluate(() => brLire('bloc:reflexes').val[0].t)).toBe('Deux');
    await page.evaluate(() => { window.__T.contenu_blocs[0].maj = 'B9'; window.__T.contenu_blocs[0].par = 'remi.d@x.fr'; window.__p = blEnregistrer(); });
    await expect(page.locator('.hi-conf')).toContainText('Remi D');
    await page.locator('[data-hc="ecraser"]').click();
    await page.evaluate(() => window.__p);
    expect(await page.evaluate(() => window.__T.contenu_blocs[0].valeur[0].t)).toBe('Deux');
    expect(await page.evaluate(() => brLire('bloc:reflexes'))).toBeNull();
  });

  test('fiches supprimées : liste et recréation', async ({ page }) => {
    await ouvrir(page);
    await poserSB(page, T0());
    await page.evaluate(() => { CNT_PAGES = [{ slug: 'esp', titre: 'ESP' }]; window.cntRecharger = async () => {}; window.buildContenuAdmin = async () => { CNT_PAGES = window.__T.contenu_pages.map(p => ({ slug: p.slug, titre: p.titre })); return true; }; });
    await page.evaluate(() => hiSupprimees());
    await expect(page.locator('.hi-supl')).toHaveCount(1);
    await expect(page.locator('.hi-supl')).toContainText('Vieille fiche');
    await page.locator('[data-hirecree]').click();
    await expect.poll(() => page.evaluate(() => window.__T.contenu_pages.map(p => p.slug))).toEqual(['esp', 'vieille']);
  });
});

/* ------------------------------------------------------------------ */
test.describe('Admin → Contenu → Suggestions (01/11/2026)', () => {
  // Faux Supabase en mémoire, pessimiste : il applique ce que fait le serveur (auteur imposé, un message
  // ne se modifie que par son auteur, le statut et les suppressions ne passent que pour le propriétaire).
  const poserSG = (page, o) => page.evaluate((o) => {
    document.getElementById('lock').style.display = 'none';
    document.getElementById('app').style.display = 'grid';
    window.__booted = true;
    MOI_ID = 20028;
    SBUSER = { id: 'u-moi', email: 'moi@test.invalid' };
    const il = h => new Date(Date.now() - h * 3600000).toISOString();
    CONTENU = {
      pages: {
        esp: { t: 'Ouvrir un ESP', i: '🎓', h: '<h2>Les étapes</h2><p>Le client <b>signe</b> la convention de compte en ligne.</p><p>Puis il verse 500 € minimum.</p>'
          + '<div class="tpl"><button class="copy" type="button">Copier</button><pre>Bonjour [Prénom]</pre></div><p><a href="#p/per" class="plink">Voir le PER</a> <label><input type="checkbox"> fait</label></p><div id="objTrain"></div>' },
        per: { t: 'Le PER', i: '💶', h: '<p>Le PER individuel.</p>' },
        divers: { t: 'Divers', i: '', h: '<p>Une fiche sans rayon.</p>' } },
      fiches: [{ i: '💶', t: 'Produits', pages: ['esp', 'per'] }],
      faq: [{ q: 'Comment annuler une formation ?', th: 'Formations', a: '<p>Écris au secrétariat.</p>' }],
      missions: { phases: [{ id: 'p1', n: 1, t: 'Fondations', missions: [{ id: '1.1', t: 'Se présenter', actions: [{ id: 'a', t: 'Remplir sa fiche' }] }] }] },
      objections: [{ o: 'C’est trop cher', r: ['Comparons le coût réel', 'Parlons de ton objectif'] }],
      faqPubliee: true,
    };
    const T = window.__T = { n: 100, appels: [], proprio: !!o.proprio, moi: { uid: 'u-moi', nom: 'Moi Test' },
      contenu_suggestions: [
        { id: 1, cible_type: 'page', cible: 'esp', titre: null, ancre: null, statut: 'ouverte', auteur_uid: 'u-autre', auteur_nom: 'Rémi A.', cree_le: il(30), maj: il(2) },
        { id: 2, cible_type: 'bloc', cible: 'faq', titre: null, ancre: { texte: 'Écris au secrétariat.', avant: 'formation ? Formations ', apres: '' }, statut: 'ouverte', auteur_uid: 'u-moi', auteur_nom: 'Moi Test', cree_le: il(20), maj: il(20) },
        { id: 3, cible_type: 'page', cible: 'per', titre: null, ancre: null, statut: 'traitee', motif: 'intégrée', traitee_par: 'Florian', traitee_le: il(5), auteur_uid: 'u-autre', auteur_nom: 'Rémi A.', cree_le: il(50), maj: il(5) },
        { id: 4, cible_type: 'libre', cible: null, titre: 'Une fiche sur le PER collectif', ancre: null, statut: 'ouverte', auteur_uid: 'u-autre', auteur_nom: 'Rémi A.', cree_le: il(40), maj: il(40) }],
      contenu_suggestion_messages: [
        { id: 11, suggestion_id: 1, texte: 'Il manque le montant minimum.', auteur_uid: 'u-autre', auteur_nom: 'Rémi A.', cree_le: il(30), modifie_le: il(1) },  // modifié après ma lecture
        { id: 12, suggestion_id: 1, texte: 'Je regarde.', auteur_uid: 'u-moi', auteur_nom: 'Moi Test', cree_le: il(10), modifie_le: null },
        { id: 13, suggestion_id: 1, texte: 'Merci !', auteur_uid: 'u-autre', auteur_nom: 'Rémi A.', cree_le: il(2), modifie_le: null },
        { id: 21, suggestion_id: 2, texte: 'Préciser l’adresse.', auteur_uid: 'u-moi', auteur_nom: 'Moi Test', cree_le: il(20), modifie_le: null },
        { id: 31, suggestion_id: 3, texte: 'Ajouter le plafond.', auteur_uid: 'u-autre', auteur_nom: 'Rémi A.', cree_le: il(50), modifie_le: null },
        { id: 41, suggestion_id: 4, texte: 'Pour les entreprises.', auteur_uid: 'u-autre', auteur_nom: 'Rémi A.', cree_le: il(40), modifie_le: null }],
      contenu_suggestions_vues: [{ suggestion_id: 1, vu_le: il(5) }, { suggestion_id: 3, vu_le: il(1) }, { suggestion_id: 4, vu_le: il(1) }] };
    const maintenant = () => new Date().toISOString();
    const q = (t) => {
      const st = { f: [], op: 'select', v: null };
      const rows = () => (T[t] || (T[t] = [])).filter(r => st.f.every(([k, v]) => r[k] === v));
      const fin = async () => {
        T.appels.push([t, st.op, st.v]);
        if (st.op === 'insert') {
          const r = { id: ++T.n, ...st.v };
          if (t === 'contenu_suggestion_messages') Object.assign(r, { auteur_uid: T.moi.uid, auteur_nom: T.moi.nom, auteur_membre_id: 20028, cree_le: maintenant(), modifie_le: null });
          T[t].push(r); return { data: null, error: null };
        }
        if (st.op === 'update') {
          rows().forEach(r => {
            if (t === 'contenu_suggestion_messages') { if (r.auteur_uid !== T.moi.uid) return; r.texte = st.v.texte; r.modifie_le = maintenant(); return; }
            if (t === 'contenu_suggestions') { if (!T.proprio) return; Object.assign(r, st.v);
              if (st.v.statut === 'traitee') { r.traitee_par = T.moi.nom; r.traitee_le = maintenant(); } else { r.traitee_par = null; r.traitee_le = null; r.motif = null; } }
          });
          return { data: null, error: null };
        }
        if (st.op === 'delete') {
          if (!T.proprio) return { data: null, error: null };
          const l = rows(); T[t] = T[t].filter(r => !l.includes(r));
          if (t === 'contenu_suggestions') T.contenu_suggestion_messages = T.contenu_suggestion_messages.filter(m => !l.some(s => s.id === m.suggestion_id));
          return { data: null, error: null };
        }
        return { data: rows().map(r => ({ ...r })), error: null };
      };
      const ch = { select() { return ch; }, eq(k, v) { st.f.push([k, v]); return ch; }, order() { return ch; }, limit() { return ch; }, in() { return ch; }, gte() { return ch; },
        update(v) { st.op = 'update'; st.v = v; return ch; }, delete() { st.op = 'delete'; return ch; }, insert(v) { st.op = 'insert'; st.v = v; return fin(); },
        maybeSingle: async () => { const r = await fin(); return { data: (r.data || [])[0] || null, error: null }; }, then: (a, b) => fin().then(a, b) };
      return ch;
    };
    SB = { from: q, rpc: async (nom, a) => {
      T.appels.push(['rpc', nom, a]);
      if (nom === 'est_admin') return { data: true, error: null };
      if (nom === 'est_proprietaire') return { data: T.proprio, error: null };
      if (nom === 'mon_uid') return { data: T.moi.uid, error: null };
      if (nom === 'membres_connectes') return { data: [], error: null };
      if (nom === 'suggestion_vue') { const v = T.contenu_suggestions_vues.find(x => x.suggestion_id === a.p_id); const m = maintenant();
        if (v) v.vu_le = m; else T.contenu_suggestions_vues.push({ suggestion_id: a.p_id, vu_le: m }); return { data: m, error: null }; }
      if (nom === 'suggestion_creer') { const id = ++T.n, m = maintenant();
        T.contenu_suggestions.push({ id, cible_type: a.p_cible_type, cible: a.p_cible, titre: a.p_titre, ancre: a.p_ancre, statut: 'ouverte', auteur_uid: T.moi.uid, auteur_nom: T.moi.nom, cree_le: m, maj: m });
        T.contenu_suggestion_messages.push({ id: ++T.n, suggestion_id: id, texte: a.p_texte, auteur_uid: T.moi.uid, auteur_nom: T.moi.nom, cree_le: m, modifie_le: null });
        return { data: id, error: null }; }
      return { data: null, error: null };
    } };
    return true;
  }, o);
  // Ouvre Admin → Contenu en passant par le vrai démarrage de l'onglet Admin (buildMembres)
  async function ouvrirSG(page, o = {}) {
    const erreurs = await ouvrir(page);
    const dialogues = [];
    page.on('dialog', d => { dialogues.push(d.type()); d.dismiss(); });
    await poserSG(page, o);
    await page.evaluate(async (h) => {
      await buildMembres();
      await new Promise(r => setTimeout(r, 50));
      location.hash = h || '#admin?s=contenu';
    }, o.hash);
    await page.waitForTimeout(150);
    return { erreurs, dialogues };
  }

  test('non-propriétaire : pas de sous-onglet Édition, l’adresse qui y mène retombe sur Suggestions', async ({ page }) => {
    const { erreurs } = await ouvrirSG(page, { proprio: false, hash: '#admin?s=contenu&c=edition' });
    expect(await page.evaluate(() => EST_PROPRIO)).toBe(false);
    await expect(page.locator('#cntSub [data-cs="edi"]')).toHaveCount(0);
    await expect(page.locator('#csv-sug')).toBeVisible();
    await expect(page.locator('#csv-edi')).toBeHidden();
    await expect.poll(() => page.evaluate(() => location.hash)).toBe('#admin?s=contenu');
    // l'éditeur n'est même pas chargé pour un admin simple
    expect(await page.evaluate(() => window.__T.appels.some(a => a[0] === 'contenu_pages'))).toBe(false);
    expect(erreurs).toEqual([]);
  });

  test('propriétaire : le sous-onglet Édition existe et passe dans l’adresse, pas Suggestions (par défaut)', async ({ page }) => {
    const { erreurs } = await ouvrirSG(page, { proprio: true, hash: '#admin?s=contenu&c=edition' });
    expect(await page.evaluate(() => EST_PROPRIO)).toBe(true);
    await expect(page.locator('#csv-edi')).toBeVisible();
    await expect(page.locator('#cntSub [data-cs="edi"]')).toHaveClass(/on/);
    await expect(page.locator('#cntListe')).toBeAttached();
    await page.locator('#cntSub [data-cs="sug"]').click();
    await expect(page.locator('#csv-sug')).toBeVisible();
    await expect.poll(() => page.evaluate(() => location.hash)).toBe('#admin?s=contenu');
    await page.locator('#cntSub [data-cs="edi"]').click();
    await expect.poll(() => page.evaluate(() => location.hash)).toBe('#admin?s=contenu&c=edition');
    expect(erreurs).toEqual([]);
  });

  test('catalogue : libres en tête, fiches par rayon, blocs nommés ; compteurs ouverts et non lus ; recherche et filtre', async ({ page }) => {
    const { erreurs } = await ouvrirSG(page, { proprio: false });
    // 3 suggestions ouvertes, 1 fil non lu (un message neuf et un message modifié après ma lecture)
    await expect(page.locator('#sgBadge')).toHaveText('3');
    await expect(page.locator('#sgBadge')).toHaveClass(/cnt/);
    await expect(page.locator('#sgNonLu')).toHaveText('1');
    await expect(page.locator('#sgBadgeIn')).toHaveText('3');
    const cat = await page.evaluate(() => ({
      items: [...document.querySelectorAll('#sgCat .sg-it')].map(b => b.dataset.sgcle),
      titres: [...document.querySelectorAll('#sgCat .sg-gh, #sgCat .sg-gt')].map(x => x.textContent),
      noms: [...document.querySelectorAll('#sgCat .sg-it .t')].map(x => x.textContent) }));
    expect(cat.items[0]).toBe('libre');
    expect(cat.items).toEqual(['libre', 'page:esp', 'page:per', 'page:divers', 'bloc:objections', 'bloc:missions', 'bloc:faq', 'bloc:fiches']);
    expect(cat.titres).toEqual(['Fiches pratiques', '💶 Produits', 'Autres', 'Blocs']);
    expect(cat.noms).toContain('Questions fréquentes');
    expect(cat.noms).toContain('Parcours en missions');
    await expect(page.locator('[data-sgcle="page:esp"] .sg-n')).toHaveText('1');
    await expect(page.locator('[data-sgcle="page:esp"] .sg-pt')).toHaveCount(1);
    await expect(page.locator('[data-sgcle="page:per"] .sg-n')).toHaveCount(0);     // seulement traitée
    await expect(page.locator('[data-sgcle="libre"] .sg-pt')).toHaveCount(0);       // déjà lue
    await page.locator('#sgQ').fill('frequentes');
    await expect(page.locator('#sgCat .sg-it')).toHaveCount(1);
    await page.locator('#sgQ').fill('');
    await page.locator('#sgOuv').check();
    expect(await page.locator('#sgCat .sg-it').evaluateAll(l => l.map(b => b.dataset.sgcle))).toEqual(['libre', 'page:esp', 'bloc:faq']);
    // ouvrir le contenu marque le fil comme lu
    await page.locator('[data-sgcle="page:esp"]').click();
    await expect(page.locator('#sgNonLu')).toBeHidden();
    await expect(page.locator('#sgBadge')).toHaveText('3');
    await expect(page.locator('.sg-msg.nv')).toHaveCount(2);                       // les deux nouveautés restent repérables
    expect(await page.evaluate(() => window.__T.appels.filter(a => a[1] === 'suggestion_vue').map(a => a[2].p_id))).toEqual([1]);
    await expect.poll(() => page.evaluate(() => location.hash)).toBe('#admin?s=contenu&sg=page%3Aesp');
    expect(erreurs).toEqual([]);
  });

  test('aperçu : fiche en .nc et blocs lisibles, sans rien d’actif', async ({ page }) => {
    const { erreurs } = await ouvrirSG(page, { proprio: false });
    await page.locator('[data-sgcle="page:esp"]').click();
    await expect(page.locator('#sgAp')).toHaveClass(/nc/);
    await expect(page.locator('#sgAp')).toContainText('convention de compte');
    await expect(page.locator('#sgAp button.copy')).toHaveCount(0);
    await expect(page.locator('#sgAp [id]')).toHaveCount(0);
    await expect(page.locator('#sgAp input[type="checkbox"]')).toBeDisabled();
    await page.locator('#sgAp a').click();
    expect(await page.evaluate(() => ({ h: location.hash, fiche: document.getElementById('psheet').classList.contains('on') })))
      .toEqual({ h: '#admin?s=contenu&sg=page%3Aesp', fiche: false });
    await page.locator('[data-sgcle="bloc:faq"]').click();
    await expect(page.locator('#sgAp h4')).toHaveText('Comment annuler une formation ?');
    await expect(page.locator('#sgAp')).toContainText('Écris au secrétariat.');
    await page.locator('[data-sgcle="bloc:missions"]').click();
    await expect(page.locator('#sgAp h3')).toHaveText('Phase 1 — Fondations');
    await expect(page.locator('#sgAp h4')).toHaveText('1.1 — Se présenter');
    await expect(page.locator('#sgAp li')).toHaveText('Remplir sa fiche');
    await page.locator('[data-sgcle="bloc:objections"]').click();
    await expect(page.locator('#sgAp li')).toHaveText(['Comparons le coût réel', 'Parlons de ton objectif']);
    expect(erreurs).toEqual([]);
  });

  test('commenter un passage : ancre gardée, citation dans le fil, surlignage, « passage modifié depuis »', async ({ page }) => {
    const { erreurs } = await ouvrirSG(page, { proprio: false });
    await page.locator('[data-sgcle="page:esp"]').click();
    // sélection à cheval sur <b>signe</b> et le texte qui suit
    await page.evaluate(() => {
      const p = [...document.querySelectorAll('#sgAp p')].find(x => x.textContent.includes('convention'));
      const b = p.querySelector('b').firstChild, apres = p.querySelector('b').nextSibling;
      const r = document.createRange(); r.setStart(b, 0); r.setEnd(apres, ' la convention'.length);
      const s = getSelection(); s.removeAllRanges(); s.addRange(r);
    });
    await expect(page.locator('#sgFlot')).toBeVisible();
    await page.locator('#sgFlot').click();
    await expect(page.locator('.sg-form .sg-cit')).toHaveText('signe la convention');
    await page.locator('#sgTexte').fill('Préciser : convention de compte-titres.');
    await page.locator('#sgEnvoyer').click();
    const a = await page.evaluate(() => window.__T.appels.find(x => x[1] === 'suggestion_creer')[2]);
    expect(a.p_cible_type).toBe('page');
    expect(a.p_cible).toBe('esp');
    expect(a.p_ancre.texte).toBe('signe la convention');
    expect(a.p_ancre.avant).toBe('Les étapes Le client ');                       // un espace entre deux blocs
    expect(a.p_ancre.apres).toBe(' de compte en ligne. Puis il verse 500 €');
    const id = await page.evaluate(() => window.__T.contenu_suggestions.find(s => s.ancre && s.cible === 'esp').id);
    const cit = page.locator('.sg-cit[data-sgcit="' + id + '"]');
    await expect(cit).toContainText('signe la convention');
    await cit.click();
    await expect(page.locator('#sgAp mark.sg-hl')).toHaveCount(2);              // un morceau dans <b>, un après
    expect(await page.locator('#sgAp mark.sg-hl').evaluateAll(l => l.map(m => m.textContent).join(''))).toBe('signe la convention');
    // le contenu change : la citation le dit, et rien n'est surligné
    await page.evaluate(() => { CONTENU.pages.esp.h = '<p>Texte entièrement réécrit.</p>'; sgRendreDet(); });
    await expect(cit.locator('.sg-mod')).toBeVisible();
    await expect(cit.locator('.sg-mod')).toHaveText('passage modifié depuis');
    await cit.click();
    await expect(page.locator('#sgAp mark.sg-hl')).toHaveCount(0);
    // commenter le contenu entier
    await page.locator('[data-sg="entier"]').click();
    await expect(page.locator('.sg-form h4')).toHaveText('Commenter le contenu entier');
    await expect(page.locator('.sg-form .sg-cit')).toHaveCount(0);
    expect(erreurs).toEqual([]);
  });

  test('suggestion libre : titre obligatoire, entrée en tête du catalogue', async ({ page }) => {
    const { erreurs } = await ouvrirSG(page, { proprio: false });
    await page.locator('.sg-tete [data-sg="nouvelle-libre"]').click();
    await expect(page.locator('#sgTitre')).toBeVisible();
    await page.locator('#sgTexte').fill('Une fiche sur la prévoyance.');
    await page.locator('#sgEnvoyer').click();
    await expect(page.locator('#sgErr')).toHaveText('Le titre est obligatoire.');
    await page.locator('#sgTitre').fill('Fiche prévoyance');
    await page.locator('#sgEnvoyer').click();
    await expect(page.locator('.sg-fil .sg-ti').first()).toHaveText('Fiche prévoyance');
    await expect(page.locator('[data-sgcle="libre"] .sg-n')).toHaveText('2');
    const a = await page.evaluate(() => window.__T.appels.find(x => x[1] === 'suggestion_creer')[2]);
    expect([a.p_cible_type, a.p_cible, a.p_titre]).toEqual(['libre', null, 'Fiche prévoyance']);
    expect(erreurs).toEqual([]);
  });

  test('fil (admin simple) : répondre, modifier son message, ni Supprimer ni statut', async ({ page }) => {
    const { erreurs } = await ouvrirSG(page, { proprio: false });
    await page.locator('[data-sgcle="page:esp"]').click();
    const fil = page.locator('[data-sgfil="1"]');
    await expect(fil.locator('.sg-msg')).toHaveCount(3);
    await expect(fil.locator('[data-sgmsg="11"] .sg-modif')).toHaveText('modifié');
    await expect(fil.locator('[data-sgmsg="11"] time')).toHaveAttribute('title', /\d{4}/);
    await expect(page.locator('[data-sgsupmsg], [data-sgsupsug], [data-sgtraiter], [data-sgrouvrir]')).toHaveCount(0);
    await expect(fil.locator('[data-sgmsg="11"] [data-sged]')).toHaveCount(0);       // pas le mien
    await expect(fil.locator('[data-sgmsg="12"] [data-sged]')).toHaveCount(1);       // le mien
    await fil.locator('[data-sgrep="1"]').fill('C’est corrigé ?');
    await fil.locator('[data-sgrepondre="1"]').click();
    await expect(page.locator('[data-sgfil="1"] .sg-msg')).toHaveCount(4);
    await expect(page.locator('[data-sgfil="1"] .sg-msg').last()).toContainText('C’est corrigé ?');
    await expect(page.locator('[data-sgfil="1"] .sg-msg').last().locator('.sg-toi')).toHaveText('toi');
    await page.locator('[data-sgmsg="12"] [data-sged]').click();
    await page.locator('[data-sgedtxt="12"]').fill('Je regarde demain.');
    await page.locator('[data-sgedok="12"]').click();
    await expect(page.locator('[data-sgmsg="12"] .sg-tx')).toHaveText('Je regarde demain.');
    await expect(page.locator('[data-sgmsg="12"] .sg-modif')).toHaveText('modifié');
    expect(erreurs).toEqual([]);
  });

  test('fil (propriétaire) : supprimer un message, traitée avec un mot puis rouvrir, supprimer la suggestion — confirmations du portail', async ({ page }) => {
    const { erreurs, dialogues } = await ouvrirSG(page, { proprio: true });
    await page.locator('[data-sgcle="page:esp"]').click();
    await page.locator('[data-sgsupmsg="13"]').click();
    await expect(page.locator('.ed-modal')).toBeVisible();
    await page.locator('.ed-modal button[type="submit"]').click();
    await expect(page.locator('[data-sgmsg="13"]')).toHaveCount(0);
    await page.locator('[data-sgtraiter="1"]').click();
    await page.locator('.ed-modal input[name="motif"]').fill('intégrée');
    await page.locator('.ed-modal button[type="submit"]').click();
    await expect(page.locator('details.sg-tr [data-sgfil="1"]')).toBeAttached();
    await expect(page.locator('details.sg-tr summary')).toHaveText('1 suggestion traitée');
    await expect(page.locator('[data-sgfil="1"] .sg-trt')).toContainText('Traitée par Moi Test');
    await expect(page.locator('[data-sgfil="1"] .sg-trt')).toContainText('— intégrée');
    await expect(page.locator('#sgBadge')).toHaveText('2');
    await page.locator('details.sg-tr summary').click();
    await page.locator('[data-sgrouvrir="1"]').click();
    await expect(page.locator('details.sg-tr')).toHaveCount(0);
    await expect(page.locator('#sgBadge')).toHaveText('3');
    // annuler ne supprime rien
    await page.locator('[data-sgsupsug="1"]').click();
    await page.locator('.ed-modal [data-a]').click();
    await expect(page.locator('[data-sgfil="1"]')).toHaveCount(1);
    await page.locator('[data-sgsupsug="1"]').click();
    await expect(page.locator('.ed-modal h3')).toContainText('2 messages');
    await page.locator('.ed-modal button[type="submit"]').click();
    await expect(page.locator('[data-sgfil="1"]')).toHaveCount(0);
    expect(await page.evaluate(() => window.__T.contenu_suggestion_messages.some(m => m.suggestion_id === 1))).toBe(false);
    expect(dialogues).toEqual([]);
    expect(erreurs).toEqual([]);
  });

  test('Mes actions : les nouvelles réponses, avec le lien vers Admin → Contenu → Suggestions', async ({ page }) => {
    const erreurs = await ouvrir(page);
    await poser(page, { atelier: ATELIER_SEMAINE_PASSEE.map(v => v === '@@SAMEDI@@' ? jours().samedi : v), dm: jours().dm });
    await poserSG(page, { proprio: false });
    const r = await page.evaluate(async () => {
      const act = () => document.querySelector('#homeActions .sact[data-act="sgnl"]');
      document.querySelector('nav.tabs [data-v="admin"]').hidden = false;
      EST_ADMIN = false; SG.ok = false; buildActions();
      const sans = !!act();
      EST_ADMIN = true; await sgCharger(); buildActions();
      const a = act();
      return { sans, txt: a && a.textContent.replace(/\s+/g, ' '), href: a && a.getAttribute('href') };
    });
    expect(r.sans).toBe(false);
    expect(r.txt).toContain('2 nouvelles réponses dans les suggestions de contenu');
    expect(r.txt).toContain('1 fil non lu');
    expect(r.href).toBe('#admin?s=contenu');
    await page.locator('#homeActions .sact[data-act="sgnl"]').click();
    await expect(page.locator('#csv-sug')).toBeVisible();
    await expect(page.locator('#cntSub [data-cs="sug"]')).toHaveClass(/on/);
    expect(erreurs).toEqual([]);
  });

  test('téléphone (390 px) : rien ne déborde, la citation et le fil tiennent', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const { erreurs } = await ouvrirSG(page, { proprio: true });
    await page.locator('[data-sgcle="page:esp"]').click();
    await expect(page.locator('[data-sgfil="1"]')).toBeVisible();
    const w = await page.evaluate(() => ({ doc: document.documentElement.scrollWidth,
      fil: document.querySelector('[data-sgfil="1"]').getBoundingClientRect().right, rep: getComputedStyle(document.querySelector('.sg-rep')).flexDirection }));
    expect(w.doc).toBeLessThanOrEqual(390);
    expect(w.fil).toBeLessThanOrEqual(390);
    expect(w.rep).toBe('column');
    expect(erreurs).toEqual([]);
  });
});

/* ------------------------------------------------------------------ */
test.describe('Panneau de fiche (01/11/2026)', () => {
  test('lien partagé vers une fiche : l’onglet Fiches pratiques en fond, pas l’accueil', async ({ page }) => {
    await page.setViewportSize({ width: 1300, height: 900 });
    const erreurs = await ouvrir(page);
    const r = await page.evaluate(() => {
      CONTENU = Object.assign(CONTENU || {}, { pages: { 'x-un': { t: 'Fiche un', i: '🧾', n: 1, h: '<p>Un.</p>' } }, fiches: [{ t: 'Outils', i: '🛠️', pages: ['x-un'] }] });
      localStorage.removeItem('kairos_ps');
      const b = document.querySelector('nav.tabs [data-v="fiches"]'); if (b) b.hidden = false;
      showTab('home'); curTab = 'home';
      history.replaceState(null, '', '#p/x-un'); HASH_INITIAL = '#p/x-un'; PS_FOND_FAIT = false;
      routeHash();
      const arrivee = { tab: curTab, ouvert: document.getElementById('psheet').classList.contains('on') };
      closePage();
      const apres = { tab: curTab, hash: location.hash };
      // une fiche ouverte ensuite depuis un autre onglet garde cet onglet en fond
      showTab('home'); curTab = 'home'; history.replaceState(null, '', '#p/x-un'); routeHash();
      return { arrivee, apres, ensuite: curTab };
    });
    expect(r.arrivee).toEqual({ tab: 'fiches', ouvert: true });
    expect(r.apres).toEqual({ tab: 'fiches', hash: '#fiches-pratiques' });
    expect(r.ensuite).toBe('home');
    expect(erreurs).toEqual([]);
  });
  test('la bulle « Un souci ? Une idée ? » ne cache pas le lien vers la fiche suivante', async ({ page }) => {
    await page.setViewportSize({ width: 1300, height: 900 });
    await ouvrir(page);
    const r = await page.evaluate(() => {
      CONTENU = Object.assign(CONTENU || {}, { pages: { 'x-un': { t: 'Fiche un', i: '🧾', n: 1, h: '<p>Un.</p>' }, 'x-deux': { t: 'Organisation Drive', i: '🧾', n: 2, h: '<p>Deux.</p>' } },
        fiches: [{ t: 'Outils', i: '🛠️', pages: ['x-un', 'x-deux'] }] });
      localStorage.removeItem('kairos_ps');
      const fb = document.getElementById('fbBtn'); fb.hidden = false;
      showPage('x-un');
      const a = document.querySelector('.ps-foot span:last-child a').getBoundingClientRect(), b = fb.getBoundingClientRect();
      return { chevauche: !(b.bottom <= a.top || b.top >= a.bottom || b.right <= a.left || b.left >= a.right) };
    });
    expect(r.chevauche).toBe(false);
  });
  const contenu = () => {
    CONTENU = Object.assign(CONTENU || {}, {
      pages: {
        'a-un': { t: 'Fiche un', i: '🧾', n: 1, h: '<p>Un.</p>' },
        'a-deux': { t: 'Fiche deux', i: '🧾', n: 2, h: '<p>Deux.</p>' },
        'b-un': { t: 'Fiche trois', i: '📞', n: 3, h: '<p>Trois.</p>' },
      },
      fiches: [
        { t: 'Administratif', i: '🧾', pages: ['a-un', 'a-deux'] },
        { t: 'Prospection', i: '📞', pages: ['b-un'] },
      ],
    });
  };
  test('fil d’Ariane « Fiches pratiques › rayon », pas de pastilles, précédente/suivante dans le rayon', async ({ page }) => {
    await page.setViewportSize({ width: 1300, height: 900 });
    const erreurs = await ouvrir(page);
    const r = await page.evaluate((f) => {
      eval('(' + f + ')')(); localStorage.removeItem('kairos_ps');
      showPage('a-deux');
      const c = document.getElementById('psheetCard');
      return { crumb: c.querySelector('.crumb').textContent.replace(/\s+/g, ' ').trim(), tabs: !!c.querySelector('.ps-tabs'),
        foot: c.querySelector('.ps-foot').textContent };
    }, contenu.toString());
    expect(r.crumb).toBe('Fiches pratiques › 🧾 Administratif');
    expect(r.tabs).toBe(false);
    expect(r.foot).toContain('← Fiche un');
    expect(r.foot).not.toContain('Fiche trois');
    // clic sur le rayon : la fiche se ferme, l'onglet Fiches pratiques s'ouvre filtré
    await page.click('#psheet .crumb a[data-ffcrumb="r0"]');
    const f = await page.evaluate(() => ({ ouvert: document.getElementById('psheet').classList.contains('on'), filtre: document.getElementById('fichesR').value,
      on: (document.querySelector('#fichesChips .on') || {}).textContent, cartes: document.querySelectorAll('#fichesListe .ff-card').length, tab: curTab }));
    expect(f).toMatchObject({ ouvert: false, filtre: 'r0', tab: 'fiches', cartes: 2 });
    expect(f.on).toContain('Administratif');
    // « Fiches pratiques » : toutes les fiches
    await page.evaluate(() => showPage('b-un'));
    await page.click('#psheet .crumb a[data-ffcrumb=""]');
    expect(await page.evaluate(() => document.getElementById('fichesR').value)).toBe('');
    expect(erreurs).toEqual([]);
  });
  test('largeur réglable à la souris, plein écran, choix retenus ; masqués sur téléphone', async ({ page }) => {
    await page.setViewportSize({ width: 1300, height: 900 });
    const erreurs = await ouvrir(page);
    await page.evaluate((f) => { eval('(' + f + ')')(); localStorage.removeItem('kairos_ps'); PS_PREF.w = 0; PS_PREF.full = false; showPage('a-un'); }, contenu.toString());
    const larg = () => page.evaluate(() => Math.round(document.getElementById('psheetCard').getBoundingClientRect().width));
    // attendre la fin de l'animation d'ouverture (le panneau glisse de 24 px) avant de viser la poignée :
    // sur la CI, plus lente, la mesure tombait en pleine animation (régression du 01/11/2026)
    await page.waitForFunction(() => !document.getElementById('psheetCard').getAnimations().some(a => a.playState === 'running'));
    const w0 = await larg();
    // un geste commencé DANS la fiche et relâché sur le fond (sélection de texte) ne la ferme pas
    const c = await page.locator('#psheet .ps-body').boundingBox();
    await page.mouse.move(c.x + 40, c.y + 20); await page.mouse.down();
    await page.mouse.move(100, c.y + 20, { steps: 4 }); await page.mouse.up();
    expect(await page.evaluate(() => document.getElementById('psheet').classList.contains('on')), 'relâché dehors : la fiche reste ouverte').toBe(true);
    // un vrai clic sur le fond la ferme toujours
    await page.mouse.click(60, 400);
    expect(await page.evaluate(() => document.getElementById('psheet').classList.contains('on'))).toBe(false);
    await page.evaluate(() => showPage('a-un'));
    await page.waitForFunction(() => !document.getElementById('psheetCard').getAnimations().some(a => a.playState === 'running'));
    const h = await page.locator('#psheet .ps-resize').boundingBox();
    await page.mouse.move(h.x + h.width / 2, h.y + 200); await page.mouse.down();
    await page.mouse.move(200, h.y + 200, { steps: 5 }); await page.mouse.up();
    const w1 = await larg();
    expect(w1).toBeGreaterThan(w0 + 200);
    expect(w1).toBeLessThanOrEqual(1300 - 60 + 1);
    expect(JSON.parse(await page.evaluate(() => localStorage.getItem('kairos_ps'))).w).toBe(w1);
    // rouverte : même largeur
    await page.evaluate(() => { closePage(); showPage('a-deux'); });
    expect(await larg()).toBe(w1);
    // plein écran
    await page.click('#psFull');
    expect(await larg()).toBe(1300);
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem('kairos_ps')).full)).toBe(true);
    await page.evaluate(() => { closePage(); showPage('a-un'); });
    expect(await larg()).toBe(1300);
    expect(await page.textContent('#psFull')).toBe('⤡');
    await page.click('#psFull');
    expect(await larg()).toBe(w1);
    // tirer vers la droite et relâcher sur le fond : la fiche reste ouverte
    await page.waitForTimeout(300);   // fin de l'animation d'entrée
    const h2 = await page.locator('#psheet .ps-resize').boundingBox();
    await page.mouse.move(h2.x + h2.width / 2, h2.y + 200); await page.mouse.down();
    await page.mouse.move(1200, h2.y + 200, { steps: 5 }); await page.mouse.up();
    expect(await page.evaluate(() => document.getElementById('psheet').classList.contains('on'))).toBe(true);
    expect(await larg()).toBe(480);
    // double-clic sur la poignée : largeur par défaut
    await page.dblclick('#psheet .ps-resize');
    expect(await larg()).toBe(w0);
    // téléphone : ni poignée ni plein écran
    await page.setViewportSize({ width: 390, height: 800 });
    expect(await page.isVisible('#psheet .ps-resize')).toBe(false);
    expect(await page.isVisible('#psFull')).toBe(false);
    expect(erreurs).toEqual([]);
  });
});

/* ------------------------------------------------------------------ */
test.describe('Habilitations : ALPSI ou CIF (01/11/2026)', () => {
  test('l’une des deux suffit, les deux ne comptent qu’une fois', async ({ page }) => {
    const erreurs = await ouvrir(page);
    const r = await page.evaluate(() => {
      const d = s => ({ hab: Object.fromEntries(Object.entries(s).map(([k, v]) => [k, { s: v }])) });
      return {
        rien: mmHabObtenues(d({})), req: MM_HAB_REQ,
        cif: mmHabObtenues(d({ mia: 'ok', miobsp: 'ok', cif: 'ok' })),
        alpsi: mmHabObtenues(d({ mia: 'ok', miobsp: 'ok', alpsi: 'ok' })),
        deux: mmHabObtenues(d({ mia: 'ok', miobsp: 'ok', alpsi: 'ok', cif: 'ok' })),
        encours: mmHabObtenues(d({ mia: 'ok', alpsi: 'encours' })),
      };
    });
    expect(r).toEqual({ rien: 0, req: 3, cif: 3, alpsi: 3, deux: 3, encours: 1 });
    expect(erreurs).toEqual([]);
  });
});

/* ------------------------------------------------------------------ */
test.describe('Mail manager : semaine écoulée et exercice (01/11/2026)', () => {
  test('la fiche et le texte donnent la semaine, et entre parenthèses le cumul de l’exercice', async ({ page }) => {
    const erreurs = await ouvrir(page);
    const r = await page.evaluate(() => {
      MOI_ID = 501; MM_SEM = mmSemCour();
      MM_EXO = [{ membre_id: 501, semaine: vAddDays(MM_SEM, -7), statut: 'brouillon', p: { r0: 6, r2b: 9 } },   // les miennes, même en brouillon
                { membre_id: 777, semaine: vAddDays(MM_SEM, -7), statut: 'publie', p: { r0: 50 } }];
      const d = { p: { r0: 2, r1: 1, r2b: 3 }, auto: { invP: { dm: 1 }, inv: { dm: 2, ad: 1 }, invPN: { dm: ['Léa'] } } };
      const div = document.createElement('div'); div.innerHTML = mmFiche(d, '', MM_SEM, {}, 501);
      const kpi = [...div.querySelectorAll('.kpi i')].map(i => i.textContent.replace(/\s+/g, ' ').trim());
      return { kpi, txt: mmTexte(d, 'Moi', MM_SEM, 501) };
    });
    expect(r.kpi).toEqual(expect.arrayContaining(['R02 (8)', 'R11 (1)', 'Découverte Métier1 (2)', 'Atelier Démarrage0 (1)']));
    expect(r.kpi.join(' ')).not.toContain('R-signature');
    expect(r.txt).toContain('- R0 : 2 (8)');
    expect(r.txt).toContain('- Découverte Métier : 1 (2) — Léa');
    expect(r.txt).not.toContain('R-signature');
    expect(erreurs).toEqual([]);
  });
});

/* ------------------------------------------------------------------ */
test.describe('Menu Forman : Autres événements (01/11/2026)', () => {
  test('une entrée, trois sous-onglets, le dernier consulté rouvert, adresses inchangées', async ({ page }) => {
    await page.setViewportSize({ width: 1300, height: 900 });
    const erreurs = await ouvrir(page);
    await page.evaluate(() => { document.getElementById('lock').style.display = 'none'; document.getElementById('app').style.display = 'grid'; window.__booted = true; localStorage.removeItem('kairos_aut'); AUT_DER = 'reu'; });
    const menu = await page.evaluate(() => [...document.querySelectorAll('#side .side-nav > *')].map(x => x.textContent.trim()).filter(Boolean));
    expect(menu.slice(menu.indexOf('Forman'), menu.indexOf('Forman') + 4)).toEqual(['Forman', 'Ateliers', 'Parcours', 'Autres événements']);
    expect(menu, 'l’annuaire est dans Admin depuis le 03/11/2026').not.toContain('Annuaire');
    await page.click('#side [data-autres]');
    expect(await page.evaluate(() => [curTab, location.hash.split('?')[0]])).toEqual(['reu', '#reunions-d-equipe']);
    expect(await page.textContent('#v-reu .aut-sub .on')).toBe('Réunions d’équipe');
    await page.click('#v-reu .aut-sub [data-aut="for"]');
    const r = await page.evaluate(() => ({ tab: curTab, hash: location.hash.split('?')[0], vue: document.querySelector('section.view.on').id,
      on: document.querySelector('#side [data-autres]').classList.contains('on'), sub: document.querySelector('#v-for .aut-sub .on').textContent }));
    expect(r).toEqual({ tab: 'for', hash: '#formations', vue: 'v-for', on: true, sub: 'Formations' });
    // ailleurs puis retour par le menu : on retombe sur Formations, et c'est retenu
    await page.click('#side [data-v="cat"]');
    expect(await page.evaluate(() => document.querySelector('#side [data-autres]').classList.contains('on'))).toBe(false);
    await page.click('#side [data-autres]');
    expect(await page.evaluate(() => [curTab, localStorage.getItem('kairos_aut')])).toEqual(['for', 'for']);
    // téléphone : le menu « Plus » propose l'entrée unique
    await page.setViewportSize({ width: 390, height: 800 });
    await page.click('#plusBtn');
    const plus = await page.evaluate(() => [...document.querySelectorAll('#plusCard a')].map(a => a.textContent.trim()));
    expect(plus).toContain('Autres événements');
    expect(plus).not.toContain('Formations');
    await page.click('#plusCard [data-autres]');
    expect(await page.evaluate(() => curTab)).toBe('for');
    expect(erreurs).toEqual([]);
  });
});

/* ------------------------------------------------------------------ */
test.describe('MCP Kairos (01/11/2026)', () => {
  test('consentement : l’identifiant est repris de l’adresse, Claude autorisé, une IA inconnue refusée', async ({ page }) => {
    const erreurs = [];
    page.on('pageerror', e => erreurs.push(e.message));
    await page.goto(PAGE + '?authorization_id=abc123#accueil'); await page.waitForTimeout(400);
    const debut = await page.evaluate(() => ({ id: sessionStorage.getItem('kairos_oauth'), search: location.search, hash: location.hash }));
    expect(debut).toEqual({ id: 'abc123', search: '', hash: '#accueil' });
    const r = await page.evaluate(async () => {
      const appels = [];
      const det = { authorization_id: 'abc123', client: { name: 'Claude' }, redirect_uri: 'https://claude.ai/api/mcp/auth_callback', scope: 'email' };
      SB = { auth: { oauth: {
          getAuthorizationDetails: async (id) => { appels.push('det:' + id); return { data: det, error: null }; },
          approveAuthorization: async (id) => { appels.push('ok:' + id); return { data: { redirect_url: '#retour-ia' }, error: null }; },
          denyAuthorization: async (id) => { appels.push('non:' + id); return { data: { redirect_url: '#refus' }, error: null }; } } },
        rpc: async (n) => n === 'mcp_etat' ? { data: { autorise: true, actif: true, bloque: false } } : { data: null },
        from: () => ({ upsert: async () => ({ error: null }) }) };
      SBUSER = { id: 'u1', email: 'x' };
      await oauthOuvrir(true);
      const b = document.getElementById('oauthBox');
      const avant = { titre: b.querySelector('h2').textContent, btns: [...b.querySelectorAll('button')].map(x => x.textContent), note: b.querySelector('.oa-note').textContent };
      b.querySelector('[data-oa="autoriser"]').click();
      await new Promise(ok => setTimeout(ok, 800));
      // IA non reconnue
      sessionStorage.setItem('kairos_oauth', 'zzz');
      det.authorization_id = 'zzz'; det.client = { name: 'Kairos officiel' }; det.redirect_uri = 'https://pirate.example/cb';
      await oauthOuvrir(true);
      const b2 = document.getElementById('oauthBox');
      const inconnu = { err: b2.querySelector('.oa-err').textContent, btns: [...b2.querySelectorAll('button')].map(x => x.textContent) };
      return { avant, appels, hash: location.hash, reste: sessionStorage.getItem('kairos_oauth'), inconnu };
    });
    expect(r.avant.titre).toBe('Relier Kairos à Claude');
    expect(r.avant.btns).toEqual(['Refuser', 'Autoriser']);
    expect(r.avant.note).toContain('les réponses que Kairos lui a renvoyées');
    expect(r.appels).toEqual(['det:abc123', 'ok:abc123', 'det:zzz']);
    expect(r.hash).toBe('#retour-ia');
    expect(r.inconnu.err).toContain('IA non reconnue');
    expect(r.inconnu.btns, 'pas de bouton Autoriser pour une IA inconnue').toEqual(['Refuser et fermer']);
    expect(erreurs).toEqual([]);
  });

  test('consentement : compte non autorisé ou MCP coupé → refus seulement', async ({ page }) => {
    const erreurs = await ouvrir(page);
    const r = await page.evaluate(async () => {
      const det = { authorization_id: 'a1', client: { name: 'ChatGPT' }, redirect_uri: 'https://chatgpt.com/connector_platform_oauth_redirect' };
      let etat = { autorise: true, actif: false, bloque: false };
      SB = { auth: { oauth: { getAuthorizationDetails: async () => ({ data: det, error: null }) } }, rpc: async () => ({ data: etat }) };
      SBUSER = { id: 'u1' };
      sessionStorage.setItem('kairos_oauth', 'a1'); await oauthOuvrir(true);
      const coupe = document.querySelector('#oauthBox .oa-err').textContent;
      sessionStorage.setItem('kairos_oauth', 'a1'); await oauthOuvrir(false);
      const nonAut = document.querySelector('#oauthBox .oa-err').textContent;
      return { coupe, nonAut, ok: !!document.querySelector('#oauthBox [data-oa="autoriser"]') };
    });
    expect(r.coupe).toContain('coupé');
    expect(r.nonAut).toContain('pas encore accès');
    expect(r.ok).toBe(false);
    expect(erreurs).toEqual([]);
  });

  test('instantané : actions, fiches verrouillées et progression envoyées, sans doublon', async ({ page }) => {
    const erreurs = await ouvrir(page);
    const r = await page.evaluate(async () => {
      const envois = [];
      SB = { from: (t) => ({ upsert: async (o) => { envois.push([t, o]); return { error: null }; } }) };
      SBUSER = { id: 'u1' }; window.__booted = true;
      MCP_ACT = [{ t: 'Remplir mon mail manager', d: 'S45 <b>lundi</b>', fait: false, href: '#mail-manager', urg: 'à faire' }];
      await mcpInstantane(false); await mcpInstantane(false);
      const d = envois[0] && envois[0][1].donnees;
      return { n: envois.length, table: envois[0] && envois[0][0], user: envois[0] && envois[0][1].user_id, act: d && d.actions, verr: d && typeof d.fiches_verrouillees };
    });
    expect(r.n, 'un second envoi identique est évité').toBe(1);
    expect(r.table).toBe('mcp_instantanes');
    expect(r.user).toBe('u1');
    expect(r.act).toEqual([{ t: 'Remplir mon mail manager', detail: 'S45 lundi', urgence: 'à faire', fait: false, lien: 'https://mykairos.fr/#mail-manager' }]);
    expect(r.verr).toBe('object');
    expect(erreurs).toEqual([]);
  });

  test('Admin → MCP : sous-onglet, membres, mots cherchés, filtres de l’historique', async ({ page }) => {
    await page.setViewportSize({ width: 1300, height: 900 });
    const erreurs = await ouvrir(page);
    const r = await page.evaluate(async () => {
      const maint = new Date().toISOString();
      const J = [
        { id: 1, cree_le: maint, user_id: 'u1', nom: 'Justine H.', ia: 'Claude', outil: 'chercher_sessions', params: { texte: 'Clés de la com', type: 'atelier' }, ecriture: false, statut: 'ok', nb: 3, question: 'Prochaines dates de Clés de la com ?', reponse_taille: 1500 },
        { id: 4, cree_le: maint, user_id: 'u1', nom: 'Justine H.', ia: 'Claude', outil: 'donner_avis', params: { avis: 'incomplet' }, ecriture: false, statut: 'ok', avis_sur: 1, resume: 'avis « incomplet » : il manque la date de Lyon' },
        { id: 2, cree_le: maint, user_id: 'u1', nom: 'Justine H.', ia: 'Claude', outil: 'publier_mail_manager', params: { confirmation: true }, ecriture: true, resume: 'a publié son mail manager S45', statut: 'ok' },
        { id: 3, cree_le: maint, user_id: 'u2', nom: 'Rémi A.', ia: 'ChatGPT', outil: 'chercher_fiches', params: { texte: 'SCPI' }, ecriture: false, statut: 'erreur', message: 'boum' },
      ];
      const q = { select(c) { q.c = c; return q; }, gte() { return q; }, order() { return q; }, limit: async () => ({ data: J, error: null }), eq() { return q; }, maybeSingle: async () => (q.c === 'reponse' ? { data: { reponse: '{"sessions": ["Clés de la com N2 — 12/11"]}' } } : { data: { actif: true } }) };
      SB = { rpc: async (n) => n === 'mcp_admin_membres' ? { data: [
          { user_id: 'u1', nom: 'Justine H.', ias: 'Claude', connecte_le: maint, derniere: maint, appels_7j: 2, appels_30j: 2, ecritures_30j: 1, erreurs_30j: 0, bloque: false },
          { user_id: 'u2', nom: 'Rémi A.', ias: 'ChatGPT', connecte_le: maint, derniere: maint, appels_7j: 1, appels_30j: 1, ecritures_30j: 0, erreurs_30j: 1, bloque: true }] } : { data: null },
        from: () => q };
      SBUSER = { id: 'u0' };
      const onglet = !!document.querySelector('#actiSub [data-s="mcp"]');   // 04/11/2026 : dans Admin → Activité
      showAdminSub('mcp'); await new Promise(ok => setTimeout(ok, 50));
      const el = document.getElementById('mcpAdmin');
      const kpi = [...el.querySelectorAll('.mcp-kpi b')].map(b => b.textContent);
      const mots = [...el.querySelectorAll('.mcp-mots')].map(m => m.textContent);
      const lignes = () => el.querySelectorAll('.panel:last-child tbody tr').length;
      const tous = el.querySelectorAll('.panel:last-child tbody tr:not(.mcp-rep)').length;
      const q1 = el.querySelector('.mcp-q').textContent;
      const avis = el.querySelector('.mcp-avis.neg').textContent;
      el.querySelector('[data-mcprep="1"]').click(); await new Promise(ok => setTimeout(ok, 30));
      const rep = document.getElementById('mcpRep1'); const repTxt = rep.hidden ? '' : rep.textContent;
      el.querySelector('[data-mcpu="u1"]').click();
      const justine = el.querySelectorAll('.panel:last-child tbody tr:not(.mcp-rep)').length;
      const sel = el.querySelector('[data-mcpf="type"]'); sel.value = 'ecriture'; sel.dispatchEvent(new Event('change', { bubbles: true }));
      const ecr = [...el.querySelectorAll('.panel:last-child tbody tr td[data-l="Détail"]')].map(t => t.textContent);
      const bloque = [...el.querySelectorAll('[data-mcpbloq]')].map(b => b.textContent);
      return { onglet, kpi, mots, tous, justine, ecr, bloque, q1, avis, repTxt, slug: tabState('admin').get('s') };
    });
    expect(r.onglet).toBe(true);
    expect(r.kpi).toEqual(['2', '2', '4', '4', '1', '1', '1']);
    expect(r.mots.join(' ')).toContain('clés de la com');
    expect(r.tous).toBe(4);
    expect(r.justine).toBe(3);
    expect(r.q1).toBe('« Prochaines dates de Clés de la com ? »');
    expect(r.avis).toBe('avis : incomplet');
    expect(r.repTxt).toContain('Clés de la com N2');
    expect(r.ecr).toEqual(['a publié son mail manager S45']);
    expect(r.bloque).toEqual(['Suspendre', 'Suspendu — rétablir']);
    expect(r.slug).toBe('mcp');
    expect(erreurs).toEqual([]);
  });

  test('Mon profil : adresse du MCP et IA connectées, coupure', async ({ page }) => {
    const erreurs = await ouvrir(page);
    const r = await page.evaluate(async () => {
      const appels = [];
      SB = { rpc: async (n, a) => { appels.push(n + (a ? ':' + JSON.stringify(a) : ''));
        return n === 'mcp_mes_connexions' ? { data: [{ client_id: 'c1', client_nom: 'Claude', ia: 'Claude', accorde_le: new Date().toISOString(), derniere: null, appels: 0 }] } : { data: 1, error: null }; } };
      SBUSER = { id: 'u1', email: 'x' };
      buildProfil(); await new Promise(ok => setTimeout(ok, 50));
      const adr = document.getElementById('pfMcpUrl').textContent;
      const ligne = document.querySelector('#pfMcpListe tbody tr').textContent;
      window.edModal = async () => ({});
      document.querySelector('[data-mcprev="c1"]').click(); await new Promise(ok => setTimeout(ok, 50));
      return { adr, ligne, appels };
    });
    expect(r.adr).toBe('https://xslusoecharxelwmbyal.supabase.co/functions/v1/mcp');
    expect(r.ligne).toContain('Claude');
    expect(r.appels).toContain('mcp_revoquer:{"p_client":"c1"}');
    expect(erreurs).toEqual([]);
  });

  test('synchronisation : une case cochée ailleurs (IA) n’est pas écrasée par l’envoi local', async ({ page }) => {
    const erreurs = await ouvrir(page);
    const r = await page.evaluate(async () => {
      let envoye = null;
      MIS = { '1.1/a': '2026-10-01T10:00:00.000Z' };
      SB = { from: () => ({ select: () => ({ maybeSingle: async () => ({ data: { donnees: { mis: { '3.6/scpi': '2026-11-01T15:00:00.000Z', '1.1/a': '!2026-09-01T10:00:00.000Z' } } } }) }),
        upsert: async (o) => { envoye = o; return { error: null }; } }) };
      SBUSER = { id: 'u1' };
      await syncPush();
      return envoye && envoye.donnees.mis;
    });
    expect(r['3.6/scpi'], 'la case cochée par l’IA est gardée').toBe('2026-11-01T15:00:00.000Z');
    expect(r['1.1/a'], 'le plus récent l’emporte').toBe('2026-10-01T10:00:00.000Z');
    expect(erreurs).toEqual([]);
  });
});

/* ------------------------------------------------------------------ */
test.describe('Ressources — simulateurs du MEGA FORMAN (02/11/2026)', () => {
  // Valeurs attendues : celles que calculent les classeurs du MEGA sur les mêmes hypothèses
  // (sauf corrections signalées dans les commentaires des simulateurs).
  const sp = s => String(s).replace(/\s/g, ' ');
  const calc = (page, id, over) => page.evaluate(([id, over]) => {
    const d = RS_SIMS.find(t => t.id === id);
    const o = d.calc(Object.assign({}, rsVals(d), over));
    return { kpis: Object.fromEntries(o.kpis.map(k => [k.k, k.v + ' | ' + (k.s || '')])), warn: o.warn || '', table: o.table, tables: o.tables };
  }, [id, over]);

  test('pastilles : changer de famille montre ses outils sans fermer le simulateur, un clic ouvre l’outil', async ({ page }) => {
    const erreurs = await ouvrir(page);
    const r = await page.evaluate(() => {
      document.getElementById('lock').style.display = 'none'; document.getElementById('app').style.display = 'grid'; window.__booted = true;
      location.hash = '#ressources?outil=jeanbrun'; routeHash();
      document.querySelector('#resSimCards [data-fam="credit"]').click();
      const apres = { sim: RS_SIM, outils: [...document.querySelectorAll('#resSimCards .rs-pk')].map(b => b.dataset.sim), cur: !!document.querySelector('#resSimCards .rs-fam.cur[data-fam="immo"]') };
      document.querySelector('#resSimCards [data-sim="paliers"]').click();
      return { apres, sim: RS_SIM, fam: document.querySelector('#resSimCards .rs-fam.on').dataset.fam, titre: document.querySelector('#resSim .rs-head h2').textContent };
    });
    expect(r.apres).toEqual({ sim: 'jeanbrun', outils: ['credit', 'paliers', 'rallong'], cur: true });
    expect(r.sim).toBe('paliers');
    expect(r.fam).toBe('credit');
    expect(r.titre).toMatch(/Prêt à paliers/);
    expect(erreurs).toEqual([]);
  });

  test('les 17 simulateurs ont un identifiant, une adresse et une famille uniques, et se calculent sans erreur', async ({ page }) => {
    const erreurs = await ouvrir(page);
    const r = await page.evaluate(() => {
      const ids = RS_SIMS.map(t => t.id), slugs = RS_SIMS.map(t => t.slug);
      const sansCat = RS_SIMS.filter(t => !RS_CATS.some(c => c[0] === t.cat)).map(t => t.id);
      const ko = []; RS_SIMS.filter(t => !t.custom).forEach(t => { try { const o = t.calc(Object.assign({}, rsVals(t))); if (!o.kpis.length || o.kpis.some(k => /NaN|undefined/.test(k.v + k.s))) ko.push(t.id); } catch (e) { ko.push(t.id + ': ' + e.message); } });
      return { n: RS_SIMS.length, ids: new Set(ids).size, slugs: new Set(slugs).size, sansCat, ko };
    });
    expect(r).toEqual({ n: 17, ids: 17, slugs: 17, sansCat: [], ko: [] });
    expect(erreurs).toEqual([]);
  });

  test('cartes rangées par famille et chaque nouveau simulateur s’ouvre par son adresse', async ({ page }) => {
    const erreurs = await ouvrir(page);
    for (const slug of ['jeanbrun', 'scpi-a-credit', 'scpi-demembrement', 'lmnp', 'plus-value-immobiliere', 'pret-a-paliers', 'rallongement-de-credit', 'reduction-d-impot', 'objectif-titre']) {
      const r = await page.evaluate((s) => {
        document.getElementById('lock').style.display = 'none'; document.getElementById('app').style.display = 'grid'; window.__booted = true;
        location.hash = '#ressources?outil=' + s; routeHash();
        return { titre: (document.querySelector('#resSim .rs-head h2') || {}).textContent || '', kpis: document.querySelectorAll('#rsOut .rs-kpi').length,
                 cats: [...document.querySelectorAll('#resSimCards .rs-fam')].map(x => x.firstChild.textContent),
                 fam: (document.querySelector('#resSimCards .rs-fam.on') || {}).dataset.fam,
                 outil: (document.querySelector('#resSimCards .rs-pk.on') || {}).dataset.sim,
                 cat: RS_SIMS.find(t => t.id === RS_SIM).cat,
                 haut: document.getElementById('resSimCards').getBoundingClientRect().height };
      }, slug);
      expect(r.kpis).toBeGreaterThan(2);
      expect(r.cats).toEqual(['Épargne', 'SCPI', 'Immobilier', 'Crédit', 'Fiscalité', 'Activité']);
      expect(r.fam).toBe(r.cat);                     // la famille du simulateur ouvert est affichée
      expect(r.outil).toBeTruthy();
      expect(r.haut).toBeLessThan(120);              // deux rangées de pastilles, pas la grille de cartes
    }
    expect(erreurs).toEqual([]);
  });

  test('SCPI à crédit : mensualité et effort cumulé du classeur CACF', async ({ page }) => {
    // Classeur CACF V1.2 : 100 250 € investis, frais de courtage 1 002,50 €, apport 11 027,50 €,
    // 90 225 € à 5,10 % sur 240 mois + 6 mois de différé total, ADI 0,3 % → 638,88 €/mois ;
    // participation cumulée 51 208,26 € ; provision délai de jouissance 138,79 €.
    await ouvrir(page);
    const r = await calc(page, 'scpifin', { part: 'autre', fcou: 1002.5, fdos: 0, fgar: 0, app: 11027.5, inv: 100250, rdt: 5664.5 / 1002.5, tx: 5.1, duree: 20, diff: 6, dtype: 'total', ass: 0.3, fisc: 0, dj: 6, nb: 2 });
    expect(sp(r.kpis['Mensualité'])).toMatch(/^638,88 €/);
    expect(sp(r.kpis['Effort total'])).toMatch(/^51 208 €/);
    expect(sp(r.kpis['Provision délai de jouissance'])).toMatch(/^139 €/);
    expect(sp(r.kpis['Dividendes'])).toMatch(/^472 €/);
  });

  test('SCPI à crédit : le choix du partenaire règle le différé et les frais (SOFIAP)', async ({ page }) => {
    // Classeur SOFIAP V1.13 : différé partiel de 6 mois → provision = 6 × (intérêts + ADI) = 2 155 €
    await ouvrir(page);
    const r = await page.evaluate(() => {
      const d = RS_SIMS.find(t => t.id === 'scpifin'); const v = Object.assign({}, rsVals(d), { part: 'sofiap' });
      Object.assign(v, d.lier(v, 'part'));
      return { v: [v.tx, v.dtype, v.diff], o: Object.fromEntries(d.calc(Object.assign(v, { inv: 100000, nb: 1, tx: 4.1, ass: 0.21, fisc: 0 })).kpis.map(k => [k.k, k.v])) };
    });
    expect(r.v).toEqual([4.25, 'partiel', 6]);
    expect(sp(r.o['Frais bancaires'])).toBe('3 900 €');          // 950 + 1 200 + 1,1 % × 100 000 + 650 (classeur : 3 881 €, caution sur le montant net d’apport)
    expect(sp(r.o['Montant emprunté'])).toBe('100 000 €');
    expect(sp(r.o['Provision délai de jouissance'])).toBe('2 155 €');
  });

  test('démembrement : capital du classeur nue-propriété, rendement corrigé ; usufruit à l’IS', async ({ page }) => {
    await ouvrir(page);
    const np = await calc(page, 'demembrement', { mode: 'np', inv: 75000, prix: 1000, vr: 900, cle: 75, duree: 5, pv: 0.3 });
    expect(sp(np.kpis['Capital au terme'])).toMatch(/^91 358 €/);      // Excel : 91 358,12
    expect(sp(np.kpis['Rendement annuel'])).toMatch(/^4,02 %/);         // Excel : 5,06 % (calculé sur 4 ans)
    const us = await calc(page, 'demembrement', { mode: 'us', inv: 20000, prix: 1000, cle: 22, duree: 5, rdt: 5.5, rl: 0, reg: 'is', is: 28 });
    expect(sp(us.kpis['Capital reconstitué'])).toMatch(/^23 600 €/);   // Excel : 4 720 × 5
    expect(sp(us.kpis['Rendement annuel net'])).toMatch(/^5,78 %/);     // Excel : 5,78 %
  });

  test('LMNP : emprunt, TVA et amortissements du classeur Résidence de services', async ({ page }) => {
    // Classeur V3.4 : 99 544,84 € empruntés à 1,4 % / 25 ans + 12 mois de différé, ADI 0,15 % → 411,58 €/mois ;
    // TVA récupérée 20 900 € ; amortissement annuel 3 375,33 € (bâti 87 760 € / 30 ans + mobilier 4 500 € / 10 ans).
    await ouvrir(page);
    const r = await calc(page, 'lmnp', { type: 'rs', tva: 1, prix: 120000, terr: 15, mob: 5400, not: 2.3, apport: 10000, fdos: 500, tx: 1.4, duree: 25, diff: 12, ass: 0.15, cpt: 0 });
    expect(sp(r.kpis['Montant emprunté'])).toMatch(/^99 545 € \| mensualité 411,58 €/);
    expect(sp(r.kpis['TVA récupérée'])).toMatch(/^20 900 €/);
    expect(sp(r.table.rows[2][4])).toBe('3 375 €');
    // l'amortissement ne crée jamais de déficit : impôt nul tant que la réserve couvre le résultat
    expect(r.table.rows.slice(1, 10).every(x => sp(x[7]) === '0 €')).toBe(true);
  });

  test('plus-value immobilière : abattements à 10 ans, surtaxe lissée, résidence principale', async ({ page }) => {
    await ouvrir(page);
    const r = await calc(page, 'pv', { usage: 'loc', pc: 300000, fc: 0, pa: 200000, ana: 2016, anc: 2026, fa: 'forf', tr: 'forf', amort: 0 });
    // 300 000 − (200 000 + 7,5 % + 15 %) = 55 000 ; IR 19 % × 70 % ; PS 17,2 % × 91,75 %
    expect(sp(r.kpis['Plus-value brute'])).toMatch(/^55 000 €/);
    expect(sp(r.kpis['Impôt sur le revenu'])).toMatch(/^7 315 €/);
    expect(sp(r.kpis['Prélèvements sociaux'])).toMatch(/^8 680 €/);
    const s = await page.evaluate(() => [rsSurtaxe(50000), rsSurtaxe(55000), rsSurtaxe(80000), rsSurtaxe(105000), rsSurtaxe(300000)]);
    expect(s.map(x => Math.round(x))).toEqual([0, 850, 1600, 2650, 18000]);
    const rp = await calc(page, 'pv', { usage: 'rp' });
    expect(sp(rp.kpis['Impôt sur la plus-value'])).toMatch(/^0 €/);
  });

  test('prêt à paliers : les chiffres du classeur « Emprunt sur 2 lignes »', async ({ page }) => {
    await ouvrir(page);
    const r = await calc(page, 'paliers', { k1: 170000, t1: 1, d1: 15, k2: 140000, t2: 1.65, d2: 25, ass: 0 });
    expect(sp(r.kpis['Mensualité lissée'])).toMatch(/^1 229,77 €/);      // Excel : 1 229,77
    expect(sp(r.kpis['Coût avec lissage'])).toMatch(/^58 930 €/);       // Excel : 58 929,81
    expect(sp(r.kpis['Une seule ligne'])).toMatch(/^1 261,77 € \| au taux du prêt long · coût 68 531 €/);
    expect(sp(r.kpis['Sans lissage'])).toMatch(/^1 587,27 € puis 569,83 €/);
    expect(sp(r.kpis['Taux équivalent'])).toMatch(/^1,43 %/);
  });

  test('rallongement : mensualité actuelle du classeur et gain net cohérent', async ({ page }) => {
    await ouvrir(page);
    const r = await calc(page, 'rallong', { crd: 153156, tx: 1.5, mr: 101, aj: 24, rp: 4 });
    expect(sp(r.kpis['Nouvelle mensualité'])).toMatch(/au lieu de 1 615,08 €$/);   // Excel : 1 615,08
    expect(r.tables[0].rows.map(x => x[0])).toEqual(['12 mois', '24 mois', '36 mois']);
    const bas = await calc(page, 'rallong', { crd: 153156, tx: 1.5, mr: 101, aj: 24, rp: 0 });
    expect(bas.warn).toMatch(/coûte plus/);                                     // placement à 0 % : perdant
  });

  test('Jeanbrun : taux et plafond suivent le niveau de loyer, plafond de loyer de la zone', async ({ page }) => {
    await ouvrir(page);
    const r = await page.evaluate(() => {
      const d = RS_SIMS.find(t => t.id === 'jeanbrun'), v = Object.assign({}, rsVals(d));
      const reg = (k, x) => { v[k] = x; Object.assign(v, d.lier(v, k)); return [v.taux, v.plaf, v.not]; };
      return { social: reg('niv', 'social'), ancien: reg('etat', 'ancien'), tres: reg('niv', 'tres'), neuf: reg('etat', 'neuf') };
    });
    expect(r).toEqual({ social: [4.5, 10000, 2.5], ancien: [3.5, 10000, 7.5], tres: [4, 12000, 7.5], neuf: [5.5, 12000, 2.5] });
    // classeur : 167 800 € × 80 % × 3,5 % = 4 698 € d'amortissement ; plafond 8 000 € au-delà de 285 714 €
    const a = await calc(page, 'jeanbrun', {});
    expect(sp(a.kpis['Amortissement annuel'])).toMatch(/^4 698 €/);
    const b = await calc(page, 'jeanbrun', { prix: 400000 });
    expect(sp(b.kpis['Amortissement annuel'])).toMatch(/^8 000 € .*plafonné/);
    // zone A, 37,19 m², intermédiaire : 14,64 × 37,19 × 1,2 = 653 € ; 700 € dépasse
    const c = await calc(page, 'jeanbrun', { loyer: 700 });
    expect(sp(c.warn)).toMatch(/dépasse le plafond intermédiaire de la zone A : 653 €/);
  });

  test('réduction d’impôt : plafond des niches et réductions perdues', async ({ page }) => {
    await ouvrir(page);
    const a = await calc(page, 'reduc', { imp: 8000, tmi: '30', per: 3000, plaf: 10000, fcpi: 3000, tfcpi: 27, fip: 0, gir: 0, autres: 0 });
    expect(sp(a.kpis['Impôt après réductions'])).toMatch(/^6 290 €/);   // 8 000 − 900 − 810
    const b = await calc(page, 'reduc', { imp: 30000, fip: 12000, tfip: 30, autres: 8000, fcpi: 0, per: 0, gir: 0 });
    expect(b.warn).toMatch(/au-delà du plafond de 10 000 €/);
    expect(sp(b.kpis['Économie d’impôt'])).toMatch(/^2 000 €/);
  });

  test('objectif de titre : R1 du classeur Manager', async ({ page }) => {
    // 600 000 € dont 33 % SCPI : 402 000 € / 25 000 € = 16,08 foyers ÷ 50 % = 32,16 R1 ; ÷ 47 semaines
    await ouvrir(page);
    const r = await calc(page, 'titre', {});
    expect(sp(r.kpis['R1 par semaine'])).toMatch(/^0,7 \| 33 R1/);
    expect(r.tables[0].rows.length).toBe(12);
  });
});

/* ------------------------------------------------------------------ */
test.describe('Annuaire réservé aux administrateurs (03/11/2026)', () => {
  test('membre simple : menu masqué, l’adresse #annuaire et showTab renvoient à l’accueil, pas de membres dans Ctrl K', async ({ page }) => {
    await ouvrir(page);
    const r = await page.evaluate(() => {
      document.getElementById('lock').style.display = 'none';
      document.getElementById('app').style.display = 'grid';
      window.__booted = true;
      EST_ADMIN = false;
      const menu = !document.querySelector('nav.tabs [data-v="ann"]') && !!document.querySelector('#frmSub [data-s="ann"]');   // 04/11/2026 : dans Admin → Forman
      location.hash = '#annuaire'; routeHash();   // menu Admin masqué : l'adresse ne mène nulle part
      const vue = (document.querySelector('section.view.on') || {}).id;
      return { menu, vue, tab: curTab, hash: location.hash, direct: showTab('ann') };
    });
    expect(r.menu, 'Annuaire : plus dans le menu, mais dans les sous-onglets Admin').toBe(true);
    expect(r.vue).toBe('v-home');
    expect(r.tab).toBe('home');
    expect(r.direct).toBe('home');
    expect(lire('template.html')).toContain('if(q.length>=2 && EST_ADMIN){');
  });

  test('administrateur : #annuaire et #admin?s=annuaire ouvrent Admin → Annuaire, filtres et tri dans l’adresse', async ({ page }) => {
    await ouvrir(page);
    const r = await page.evaluate(() => {
      document.getElementById('lock').style.display = 'none';
      document.getElementById('app').style.display = 'grid';
      window.__booted = true;
      EST_ADMIN = true;
      try{ buildAnn(); }catch(e){}
      document.querySelectorAll('nav.tabs [data-v="admin"]').forEach(x => x.hidden = false);
      location.hash = '#annuaire'; routeHash();
      const ancien = { vue: (document.querySelector('section.view.on') || {}).id, tab: curTab, sous: curSub };
      showTab('home'); curTab = 'home';
      location.hash = '#admin?s=annuaire&f_nc=nantes&tri=name.asc'; routeHash();
      const sv = document.getElementById('sv-ann');
      const nouveau = { vue: (document.querySelector('section.view.on') || {}).id, sous: curSub, on: sv.classList.contains('on'),
        ville: document.querySelector('#v-ann tr.colf input[data-f="nc"]').value, tri: ANN_SORT.col + '.' + ANN_SORT.dir,
        lien: hashFor('admin') };
      showAdminSub('mbr');
      const ailleurs = hashFor('admin');
      return { ancien, nouveau, ailleurs };
    });
    expect(r.ancien).toEqual({ vue: 'v-admin', tab: 'admin', sous: 'ann' });
    expect(r.nouveau.vue).toBe('v-admin');
    expect(r.nouveau.sous).toBe('ann');
    expect(r.nouveau.on).toBe(true);
    expect(r.nouveau.ville).toBe('nantes');
    expect(r.nouveau.tri).toBe('name.asc');
    expect(r.nouveau.lien).toContain('s=annuaire');
    expect(r.nouveau.lien).toContain('tri=name.asc');
    expect(r.ailleurs, 'les filtres de l’annuaire ne suivent pas sur Admin → Membres').toBe('#admin');
  });
  test('membre simple : un nom de la lignée n’ouvre plus de fiche, un admin si', async ({ page }) => {
    await ouvrir(page);
    const r = await page.evaluate(() => {
      document.getElementById('lock').style.display = 'none';
      document.getElementById('app').style.display = 'grid';
      if(!M.length) M = [{ id: 1, name: 'Test Membre', tel: '', mail: '', date: '2024-01-01', parrain: 'Aucun', mgr: 'Aucun', city: '', cp: '', nn: 'test membre', nm: '', nt: '', np: 'aucun', ng: 'aucun', nc: '' }];
      const id = M[0].id;
      EST_ADMIN = false; document.body.classList.remove('est-admin');
      openSheet(id);
      const membre = document.getElementById('sheet').classList.contains('on');
      const s = document.createElement('span'); s.className = 'lig-open'; s.textContent = 'x'; document.body.appendChild(s);
      const curseur = getComputedStyle(s).cursor;
      EST_ADMIN = true; openSheet(id);
      const admin = document.getElementById('sheet').classList.contains('on');
      closeSheet(); s.remove();
      return { membre, admin, curseur };
    });
    expect(r.membre).toBe(false);
    expect(r.curseur).not.toBe('pointer');
    expect(r.admin).toBe(true);
  });

  test('chargement : annuaire complet si la base l’autorise (admin), sinon version publique', async ({ page }) => {
    await ouvrir(page);
    const r = await page.evaluate(async () => {
      const lu = [];
      const faux = complet => ({ from: t => ({ select: () => ({ eq: () => ({ maybeSingle: async () => {
        lu.push(t);
        if(t === 'donnees_reseau') return { data: complet ? { payload: { qui: 'complet' } } : null, error: null };
        return { data: { payload: { qui: 'public' } }, error: null };
      } }) }) }) });
      const avant = [SB, SBUSER];
      SBUSER = { id: 'u' };
      SB = faux(true);  const admin = await chargerDonnees(); const luAdmin = lu.splice(0);
      SB = faux(false); const membre = await chargerDonnees(); const luMembre = lu.splice(0);
      [SB, SBUSER] = avant;
      return { admin: admin.qui, luAdmin, membre: membre.qui, luMembre };
    });
    expect(r.admin).toBe('complet');
    expect(r.luAdmin).toEqual(['donnees_reseau']);
    expect(r.membre).toBe('public');
    expect(r.luMembre).toEqual(['donnees_reseau', 'donnees_reseau_public']);
  });
});

test.describe('Accueil : liens dans le message de bienvenue (03/11/2026)', () => {
  test('[texte](https://…) devient un lien, le reste reste échappé', async ({ page }) => {
    await ouvrir(page);
    const r = await page.evaluate(() => ({
      lien: liensTexte('Voir [le site](https://exemple.fr/a?b=1&c=2) et <b>x</b>'),
      js: liensTexte('[piège](javascript:alert(1))'),
    }));
    expect(r.lien).toBe('Voir <a href="https://exemple.fr/a?b=1&amp;c=2" target="_blank" rel="noopener">le site</a> et &lt;b&gt;x&lt;/b&gt;');
    expect(r.js).not.toContain('<a');
  });
});

/* ------------------------------------------------------------------ */
test.describe('Accueil « check rapide » (03/11/2026)', () => {
  const MISSIONS = JSON.parse(lire('tests/missions.json'));
  const poserAcc = (page, o = {}) => page.evaluate(({ missions, o }) => {
    document.getElementById('lock').style.display = 'none';
    document.getElementById('app').style.display = 'grid';
    window.__booted = true;
    CONTENU = { pages: {}, nav: [], missions, reflexes: [{ t: 'Une étape à la fois', d: 'Aller bien.' }], accueil: { intro: 'Outil interne. [le site](https://exemple.fr)', valeurs: [{ t: 'Ambition', i: '🚀' }] },
      ressources: [{ t: 'MyProdémial', u: 'https://my.exemple.fr/' }, { t: 'Sans lien', u: '' }] };
    MOI_ID = 20028; byId.set(20028, { id: 20028, name: 'Test MOI' });
    if(o.filleul){ ADH.add(30001); children.set(norm('Test MOI'), [{ id: 30001, name: 'Filleul Un' }]); } else children.delete(norm('Test MOI'));
    PARCOURS = { statut: 'ROLE_NEOMAN', etapes: o.etapes || {} };
    CHECK = {}; MIS = o.mis || {}; PORTES = {}; VU = o.vu || {};
    SBUSER = { id: 'u1', email: 'moi@test.invalid' };
    SB = { rpc: async () => ({ data: [], error: null }) };
    buildContenu(); majParcours(); buildWelcome(); homeLayout();
    return true;
  }, { missions: MISSIONS, o });

  test('structure : actions + parcours à gauche, 7 jours à droite ; plus de rituels ni de ressources sur l’accueil', async ({ page }) => {
    const erreurs = await ouvrir(page);
    await poserAcc(page);
    const r = await page.evaluate(() => ({
      gauche: [...document.querySelectorAll('#hcolA > [id]')].map(x => x.id),
      droite: [...document.querySelectorAll('#hcolB > [id]')].map(x => x.id),
      parcoursDetail: document.getElementById('homeParcoursPanel').closest('section').id,
      mini: document.querySelectorAll('#homeParcoursMini .pm-ph').length,
      rituelsVisibles: !!document.getElementById('homeRituelsPanel').offsetParent,
      resVisibles: !!document.getElementById('homeResPanel').offsetParent,
      rac: [...document.querySelectorAll('#homeRac .rac')].map(a => a.textContent),
      menu: !!document.querySelector('#side [data-v="parc"]'),
    }));
    expect(r.droite).toContain('homeWeekPanel');
    expect(r.gauche).toContain('homeActionsPanel');
    expect(r.gauche).toContain('homeParcoursMini');
    expect(r.parcoursDetail).toBe('v-parc');
    expect(r.mini).toBe(MISSIONS.phases.length);
    expect(r.rituelsVisibles).toBe(false);
    expect(r.resVisibles).toBe(false);
    expect(r.rac.join('|')).toContain('MyProdémial');
    expect(r.rac.join('|')).not.toContain('Sans lien');
    expect(r.menu).toBe(true);
    expect(erreurs).toEqual([]);
  });

  test('profil : nouveau → parcours avant les actions ; parrain → mail manager de la lignée en premier en dessous', async ({ page }) => {
    await ouvrir(page);
    await poserAcc(page);
    const nouveau = await page.evaluate(() => ({ n: estNouveau(), p: estParrain(), ordre: [...document.querySelectorAll('#hcolA > [id]')].map(x => x.id) }));
    expect(nouveau.n).toBe(true);
    expect(nouveau.p).toBe(false);
    expect(nouveau.ordre.indexOf('homeParcoursMini')).toBeLessThan(nouveau.ordre.indexOf('homeActionsPanel'));
    await poserAcc(page, { filleul: true });
    const parrain = await page.evaluate(() => ({ p: estParrain(), more: [...document.querySelectorAll('#homeMore > [id]')].map(x => x.id),
      ordre: [...document.querySelectorAll('#hcolA > [id]')].map(x => x.id) }));
    expect(parrain.p).toBe(true);
    expect(parrain.more[0]).toBe('homeMMLig');
    expect(parrain.ordre.indexOf('homeActionsPanel')).toBeLessThan(parrain.ordre.indexOf('homeParcoursMini'));
  });

  test('bienvenue : présentation ouverte les 3 premiers jours, repliée ensuite, le choix explicite l’emporte', async ({ page }) => {
    await ouvrir(page);
    await poserAcc(page, { vu: { wv: { n: 2, j: '2000-01-01' } } });
    const debut = await page.evaluate(() => !!document.querySelector('#welcome .wabout'));
    await poserAcc(page, { vu: { wv: { n: 4, j: '2000-01-01' } } });
    const apres = await page.evaluate(() => !!document.querySelector('#welcome .wabout'));
    await page.click('#welcome [data-wtog]');
    const rouvert = await page.evaluate(() => ({ about: !!document.querySelector('#welcome .wabout'), lien: (document.querySelector('#welcome .wabout a') || {}).href }));
    expect(debut).toBe(true);
    expect(apres).toBe(false);
    expect(rouvert.about).toBe(true);
    expect(rouvert.lien).toBe('https://exemple.fr/');
  });

  test('personnaliser : masquer un bloc, changer l’ordre, revenir au conseillé', async ({ page }) => {
    await ouvrir(page);
    await poserAcc(page);
    await page.click('#welcome [data-hperso]');
    await page.uncheck('#hperso [data-hpv="homeWeekPanel"]');
    const masque = await page.evaluate(() => document.getElementById('homeWeekPanel').classList.contains('hl-off'));
    const avant = await page.evaluate(() => homeOrdre()[1]);
    await page.click('#hperso [data-hpm="' + avant + '"][data-d="-1"]');
    const apres = await page.evaluate(() => ({ premier: homeOrdre()[0], dom: document.querySelector('#homeMore > [id]').id, sync: !!(VU.hl && VU.hl.t) }));
    await page.click('#hperso [data-hpreset]');
    const reset = await page.evaluate(() => ({ week: document.getElementById('homeWeekPanel').classList.contains('hl-off'), ordre: homeOrdre().join(',') === homeOrdreConseille().join(',') }));
    expect(masque).toBe(true);
    expect(apres.premier).toBe(avant);
    expect(apres.dom).toBe(avant);
    expect(apres.sync).toBe(true);
    expect(reset).toEqual({ week: false, ordre: true });
  });

  test('actions faites repliées sur une ligne ; une mission ouvre l’onglet Mon parcours', async ({ page }) => {
    await ouvrir(page);
    await poserAcc(page);
    const r = await page.evaluate(() => {
      semMarquer('reflexe');
      buildActions();
      const resume = (document.querySelector('#homeActions .sact-faites:not(.sact-autres) summary') || {}).textContent || '';
      const visibles = [...document.querySelectorAll('#homeActions > .sact')].filter(a => a.classList.contains('fait')).length;
      return { visibles, resume };
    });
    expect(r.visibles).toBe(0);
    expect(r.resume).toContain('faite');
    const lien = await page.$('#homeActions .sact[data-mimis]');
    if(lien){ await lien.click(); expect(await page.evaluate(() => curTab)).toBe('parc'); }
  });

  test('téléphone (390 px) : une colonne, rien ne déborde', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 800 });
    await ouvrir(page);
    await poserAcc(page);
    const r = await page.evaluate(() => ({ larg: document.documentElement.scrollWidth, cols: getComputedStyle(document.getElementById('homeGrid')).gridTemplateColumns.split(' ').length }));
    expect(r.larg).toBeLessThanOrEqual(390);
    expect(r.cols).toBe(1);
  });
});

/* ------------------------------------------------------------------ */
test.describe('Dévoilement progressif (03/11/2026)', () => {
  const MISSIONS = JSON.parse(lire('tests/missions.json'));
  const poserDv = (page, o = {}) => page.evaluate(({ missions, o }) => {
    document.getElementById('lock').style.display = 'none';
    document.getElementById('app').style.display = 'grid';
    window.__booted = true;
    CONTENU = { pages: {}, nav: [], missions, reflexes: [], accueil: { valeurs: [{ t: 'Ambition', i: '🚀' }] },
      ressources: [{ t: 'Discord de la lignée', u: 'https://discord.com/channels/1' }] };
    MOI_ID = 20028; byId.set(20028, { id: 20028, name: 'Test MOI', parrain: 'Parrain TEST' });
    byNormName.set(norm('Parrain TEST'), { id: 20001, name: 'Parrain TEST' });
    children.delete(norm('Test MOI'));
    ADH.add(20028);
    PARCOURS = { statut: o.statut || 'ROLE_NEOMAN', etapes: o.etapes || {} };
    CHECK = {}; MIS = o.mis || {}; PORTES = o.portes || {}; VU = o.vu || {};
    EST_ADMIN = !!o.admin; APERCU = null; J0_MONTRE = !!o.sansJ0;
    SBUSER = { id: 'u1', email: 'moi@test.invalid' };
    SB = { rpc: async () => ({ data: [], error: null }) };
    majParcours(); buildActions(); majDevoilement();
    return true;
  }, { missions: MISSIONS, o });
  const ouverts = page => page.evaluate(() => ['surv','mm','res','veille','lig'].filter(v => !document.querySelector('#side [data-v="'+v+'"]').classList.contains('nv-lock')));

  test('un nouveau ne voit que l’essentiel ; une adresse cachée mène à l’accueil ; Ctrl K ne propose rien de caché', async ({ page }) => {
    const erreurs = await ouvrir(page);
    await poserDv(page, { sansJ0: true });
    expect(await ouverts(page)).toEqual([]);
    const r = await page.evaluate(() => {
      const v = showTab('veille');
      return { v, tab: dvOngletDuGroupe('Ressources — simulateurs'), ok: ongletOuvert('res') };
    });
    expect(r.v).toBe('home');
    expect(r.tab).toBe('res');
    expect(r.ok).toBe(false);
    expect(erreurs).toEqual([]);
  });

  // 05/11/2026 (règle Florian) : Mes sessions et Mail Manager attendent le point d'étape 1 (ou BEMAN), comme Ressources et Veille
  test('la Découverte Métier n’ouvre plus rien ; le point d’étape 1 ouvre Mes sessions, Mail Manager, Ressources et Veille, annoncés comme nouveaux', async ({ page }) => {
    await ouvrir(page);
    await poserDv(page, { sansJ0: true });
    await poserDv(page, { sansJ0: true, etapes: { dm: { d: '2026-10-01' } }, vu: await page.evaluate(() => VU) });
    expect(await ouverts(page)).toEqual([]);
    await poserDv(page, { sansJ0: true, etapes: { dm: { d: '2026-10-01' } }, portes: { porte1: { statut: 'validee' } }, vu: await page.evaluate(() => VU) });
    expect(await ouverts(page)).toEqual(['surv', 'mm', 'res', 'veille']);
    const r = await page.evaluate(() => ({ neufs: VU.dv.n, carte: document.getElementById('homeDv').textContent,
      pastille: document.querySelector('#side [data-v="surv"]').classList.contains('nv-new') }));
    expect(r.neufs).toEqual(expect.arrayContaining(['surv', 'mm']));
    expect(r.carte).toContain('Nouveau pour toi');
    expect(r.pastille).toBe(true);
    // première visite : encart de découverte, la pastille disparaît
    const v = await page.evaluate(() => { document.querySelector('#side [data-v="surv"]').hidden = false; const t = showTab('surv'); return { t, tour: !!document.querySelector('#v-surv .dv-tour'), n: VU.dv.n }; });
    expect(v.t).toBe('surv');
    expect(v.tour).toBe(true);
    expect(v.n).not.toContain('surv');
    const beman = await (async () => { await poserDv(page, { sansJ0: true, statut: 'ROLE_BEMAN' }); return ouverts(page); })();
    expect(beman).toEqual(['surv', 'mm', 'res', 'veille']);
  });

  test('administrateur : tout est ouvert ; l’aperçu « phase 1 validée » referme et se quitte', async ({ page }) => {
    await ouvrir(page);
    await poserDv(page, { admin: true, sansJ0: true });
    expect((await ouverts(page)).length).toBe(5);
    await page.evaluate(() => apercuChoisir('p1'));
    const ap = await ouverts(page);
    const band = await page.evaluate(() => !!document.getElementById('apercuBand'));
    await page.evaluate(() => apercuChoisir(null));
    expect(ap).toEqual([]);   // « phase 1 » simulée : missions faites, point d'étape 1 pas encore validé → rien (05/11/2026)
    expect(band).toBe(true);
    expect((await ouverts(page)).length).toBe(5);
  });

  test('premier jour : 3 écrans, puis la carte du parrain (plus de checklist « Ma première semaine », 05/11/2026)', async ({ page }) => {
    await ouvrir(page);
    await poserDv(page);
    expect(await page.evaluate(() => document.getElementById('j0').classList.contains('on'))).toBe(true);
    await page.click('#j0 [data-j0="1"]');
    await page.click('#j0 [data-j0="1"]');
    await page.click('#j0 [data-j0fin]');
    const r = await page.evaluate(() => ({ j0: !!VU.j0, ck: document.querySelectorAll('#homeJ0, .j0-it').length, par: document.getElementById('homeParrain').textContent,
      autres: !!document.querySelector('#homeActions .sact-autres') || document.querySelectorAll('#homeActions > .sact').length <= 1 }));
    expect(r.j0).toBe(true);
    expect(r.ck).toBe(0);                                   // checklist retirée
    expect(r.par).toContain('Parrain TEST');
    expect(r.autres).toBe(true);
  });

  test('groupe Forman : ouvert d’emblée à un adhérent ; sans cotisation, visible mais grisé avec l’explication', async ({ page }) => {
    await ouvrir(page);
    await poserDv(page, { sansJ0: true });
    const sans = await page.evaluate(() => {
      ADH.delete(20028); majDevoilement();
      const t = showTab('cat');
      const sec = document.getElementById('v-cat');
      return { t, grise: document.querySelector('#side [data-v="cat"]').classList.contains('nv-cotis'),
        cache: document.querySelector('#side [data-v="pd"]').classList.contains('nv-lock'),
        off: sec.classList.contains('cotis-off'), msg: (sec.querySelector('.cotis-lock') || {}).textContent || '' };
    });
    expect(sans.t).toBe('cat');
    expect(sans.grise).toBe(true);
    expect(sans.cache).toBe(false);
    expect(sans.off).toBe(true);
    expect(sans.msg).toContain('Débloqué lorsque tu auras pris ta cotisation FORMAN');
    const avec = await page.evaluate(() => {
      ADH.add(20028); majDevoilement(); showTab('reu');
      return { grise: document.querySelector('#side [data-v="cat"]').classList.contains('nv-cotis'),
        off: document.getElementById('v-cat').classList.contains('cotis-off'), reuOff: document.getElementById('v-reu').classList.contains('cotis-off') };
    });
    expect(avec).toEqual({ grise: false, off: false, reuOff: false });
  });

  test('mission terminée : un bravo à l’écran, une seule fois', async ({ page }) => {
    await ouvrir(page);
    await poserDv(page, { sansJ0: true });
    const r = await page.evaluate(() => {
      const m = misPhases()[0].missions.find(x => x.id === '1.6');
      m.actions.forEach(a => { MIS['1.6/' + a.id] = '2026-11-01T10:00:00Z'; });
      dvCelebrer();
      const t1 = document.getElementById('bravoToast');
      const premier = t1 && t1.classList.contains('on') && t1.textContent;
      t1.classList.remove('on'); dvCelebrer();
      return { premier, second: t1.classList.contains('on') };
    });
    expect(r.premier).toContain('1.6');
    expect(r.second).toBe(false);
  });

  test('parrain : un filleul absent depuis 7 jours et un filleul bloqué donnent des actions', async ({ page }) => {
    await ouvrir(page);
    await poserDv(page, { sansJ0: true });
    const r = await page.evaluate(() => {
      LIG = { liste: [
        { membre_id: 501, nom: 'Anne ABSENTE', parrain_id: 20028, connecte: true, parcours: { statut: 'ROLE_NEOMAN', etapes: {} } },
        { membre_id: 502, nom: 'Bob BLOQUE', parrain_id: 20028, connecte: true, parcours: { statut: 'ROLE_NEOMAN', etapes: { dm: { d: '2026-01-01' } } } } ],
        parc: { 502: { mis: { '1.2/bac': '2026-01-05T10:00:00Z' } } }, mm: {}, moi: [], vict: [], bravos: {} };
      LIG_ACT = { 501: '2020-01-01T10:00:00Z', 502: new Date().toISOString() };
      return parrainActions().map(a => a.t);
    });
    expect(r.join('|')).toContain('Prendre des nouvelles de Anne ABSENTE');
    expect(r.join('|')).toMatch(/Débloquer Bob sur la mission/);
  });
});

/* ------------------------------------------------------------------ */
test.describe('Aperçu admin simulé (04/11/2026)', () => {
  const MISSIONS = JSON.parse(lire('tests/missions.json'));
  const poser = page => page.evaluate((missions) => {
    document.getElementById('lock').style.display = 'none';
    document.getElementById('app').style.display = 'grid';
    window.__booted = true;
    CONTENU = { pages: { 'esp': { t: 'ESP', h: '' }, 'primo-liste': { t: 'Primo-liste', h: '' } }, nav: [], missions, reflexes: [], accueil: { valeurs: [] }, ressources: [] };
    MOI_ID = 20028; byId.set(20028, { id: 20028, name: 'Test MOI', parrain: 'Aucun' }); ADH.add(20028);
    PARCOURS = { statut: 'ROLE_XMAN', etapes: { dm: { d: '2025-01-01' } } };
    MIS = { _mig: 1, '1.2/bac': '2025-01-05T10:00:00Z' }; CHECK = {}; PORTES = {}; VU = {};
    EST_ADMIN = true; APERCU = null; J0_MONTRE = true;
    SBUSER = { id: 'u1', email: 'moi@test.invalid' };
    window.__sync = 0; SB = { rpc: async () => ({ data: [], error: null }), from: () => ({ upsert: async () => { window.__sync++; return {}; } }) };
    majParcours(); majDevoilement();
    return true;
  }, MISSIONS);
  const etat = page => page.evaluate(() => {
    const ph = misPhases(); const p1 = ph[0], p2 = ph[1];
    return { p1: miPhaseProg(p1).ok + '/' + miPhaseProg(p1).tot, p2ouverte: miPhaseOuverte(p2), adh: estAdherentForman(),
      j0: !!(document.getElementById('j0') && document.getElementById('j0').classList.contains('on')),
      mis: Object.keys(MIS).length, statut: PARCOURS.statut };
  });

  test('« sans cotisation (nouveau) » et « adhérent (nouveau) » : rien de validé, visite guidée ; « phase 1 validée » : phase 1 complète, phase 2 encore fermée ; retour à la vraie progression', async ({ page }) => {
    await ouvrir(page);
    await poser(page);
    const vrai = await page.evaluate(() => ({ mis: Object.keys(MIS).length, statut: PARCOURS.statut }));
    await page.evaluate(() => apercuChoisir('nonadh'));
    const nonadh = await etat(page);
    expect(nonadh.p1.startsWith('0/')).toBe(true);
    expect(nonadh.adh).toBe(false);
    expect(nonadh.j0).toBe(true);
    await page.evaluate(() => { document.getElementById('j0').classList.remove('on'); apercuChoisir('adh'); });
    const adh = await etat(page);
    expect(adh.adh).toBe(true);
    expect(adh.j0).toBe(true);
    await page.evaluate(() => { document.getElementById('j0').classList.remove('on'); apercuChoisir('p1'); });
    const p1 = await etat(page);
    const [ok, tot] = p1.p1.split('/').map(Number);
    expect(ok).toBe(tot);
    expect(p1.p2ouverte).toBe(false);
    expect(p1.statut).toBe('ROLE_NEOMAN');
    // les fiches suivent la progression simulée, pas les droits admin
    expect(await page.evaluate(() => ficheAcces('esp').via)).not.toBe('admin');
    // phase 2 validée : point d'étape 1 validé par le parrain → phase 2 faite ; parrain : demande fictive à valider
    await page.evaluate(() => apercuChoisir('p2'));
    const p2 = await page.evaluate(() => ({ porte1: miPorte('porte1').ouverte, p2: miPhaseProg(misPhases()[1]).ok === miPhaseProg(misPhases()[1]).tot, statut: PARCOURS.statut }));
    expect(p2).toEqual({ porte1: true, p2: true, statut: 'ROLE_BEMAN' });
    await page.evaluate(() => apercuChoisir('p3'));
    const p3 = await page.evaluate(() => ({ parrain: estParrain(), demande: document.getElementById('homePortes').textContent, lig: ongletOuvert('lig') }));
    expect(p3.parrain).toBe(true);
    expect(p3.demande).toContain('Filleul exemple');
    expect(p3.lig).toBe(true);
    await page.evaluate(() => apercuChoisir(null));
    const apres = await page.evaluate(() => ({ mis: Object.keys(MIS).length, statut: PARCOURS.statut, sync: window.__sync, av: A_VALIDER.length }));
    expect(apres.av).toBe(0);
    expect(apres.mis).toBe(vrai.mis);
    expect(apres.statut).toBe(vrai.statut);
  });
});

test.describe('Phase fermée (04/11/2026)', () => {
  const MISSIONS = JSON.parse(lire('tests/missions.json'));
  test('ni missions ni compteur : l’objectif de statut et comment l’ouvrir', async ({ page }) => {
    await ouvrir(page);
    const r = await page.evaluate((missions) => {
      document.getElementById('lock').style.display = 'none';
      document.getElementById('app').style.display = 'grid';
      window.__booted = true;
      CONTENU = { pages: {}, nav: [], missions, reflexes: [] };
      MOI_ID = 20028; byId.set(20028, { id: 20028, name: 'Test MOI' });
      PARCOURS = { statut: 'ROLE_NEOMAN', etapes: { com_n1: { d: '2026-01-01' } } }; MIS = { _mig: 1 }; PORTES = {}; CHECK = {};
      majParcours(); showTab('parc'); curTab = 'parc';
      MI_PHASE = 'p2'; MI_CHOISIE = true; buildMissions();
      const puce = [...document.querySelectorAll('.mi-chip')][1].textContent;
      const puce3 = [...document.querySelectorAll('.mi-chip')][2].textContent;
      return { puce, puce3, missions: document.querySelectorAll('#homeParcoursPanel details.mi').length,
        ferme: (document.querySelector('.mi-ferme') || {}).textContent || '' };
    }, MISSIONS);
    expect(r.puce).toContain('Vise BEMAN');
    expect(r.puce).not.toMatch(/\d+\/\d+/);
    expect(r.puce3).not.toMatch(/\d+\/\d+/);
    expect(r.missions).toBe(0);
    expect(r.ferme).toContain('Termine toutes les missions de la phase 1');
    expect(r.ferme).toContain('point d’étape 1');
  });

  test('phase 4 (plus « à venir ») : point d’étape 2 + passage ADMAN, sans compteur ni mission', async ({ page }) => {
    await ouvrir(page);
    const m = JSON.parse(JSON.stringify(MISSIONS));
    const p4 = m.phases.find(p => p.id === 'p4'); delete p4.avenir;
    p4.missions = [{ id: '4.1', t: 'ESP Manager', actions: [{ id: 'esp_manager', t: 'ESP Manager réalisé', v: 'moi' }] }];
    const r = await page.evaluate((missions) => {
      document.getElementById('lock').style.display = 'none';
      document.getElementById('app').style.display = 'grid';
      window.__booted = true;
      CONTENU = { pages: {}, nav: [], missions, reflexes: [] };
      MOI_ID = 20028; byId.set(20028, { id: 20028, name: 'Test MOI' });
      PARCOURS = { statut: 'ROLE_NEOMAN', etapes: {} }; MIS = { _mig: 1 }; PORTES = {}; CHECK = {};
      majParcours(); showTab('parc'); curTab = 'parc';
      MI_PHASE = 'p4'; MI_CHOISIE = true; buildMissions();
      const puce = [...document.querySelectorAll('.mi-chip')][3].textContent;
      return { puce, missions: document.querySelectorAll('#homeParcoursPanel details.mi').length, ferme: (document.querySelector('.mi-ferme') || {}).textContent || '' };
    }, m);
    expect(r.puce).toContain('Vise MAN et plus');
    expect(r.puce).not.toContain('à venir');
    expect(r.puce).not.toMatch(/\d+\/\d+/);
    expect(r.missions).toBe(0);
    expect(r.ferme).toContain('phase 2');
    expect(r.ferme).toContain('point d’étape 2');
    expect(r.ferme).toContain('ADMAN');
  });
});

test.describe('Admin → Forman (04/11/2026)', () => {
  test('un onglet Forman regroupe Annuaire, Statistiques, Nouveautés ; les anciennes adresses restent valables', async ({ page }) => {
    await ouvrir(page);
    const r = await page.evaluate(() => {
      document.getElementById('lock').style.display = 'none';
      document.getElementById('app').style.display = 'grid';
      window.__booted = true; EST_ADMIN = true;
      document.querySelectorAll('nav.tabs [data-v="admin"]').forEach(x => x.hidden = false);
      const haut = [...document.querySelectorAll('#adminSub button')].map(b => b.dataset.s);
      const dans = [...document.querySelectorAll('#frmSub button')].map(b => b.dataset.s);
      showTab('admin'); curTab = 'admin'; showAdminSub('stats');
      const vu = { frm: document.getElementById('sv-frm').classList.contains('on'), stats: document.getElementById('sv-stats').classList.contains('on'),
        bouton: document.querySelector('#adminSub button.on').dataset.s, lien: hashFor('admin') };
      showAdminSub('mbr');
      const ailleurs = document.getElementById('sv-frm').classList.contains('on');
      showAdminSub('frm');
      return { haut, dans, vu, ailleurs, retour: curSub };
    });
    expect(r.haut).toContain('frm');
    expect(r.haut).not.toContain('ann');
    expect(r.haut).not.toContain('stats');
    expect(r.haut).not.toContain('nouv');
    expect(r.dans).toEqual(['ann', 'stats', 'nouv']);
    expect(r.vu).toEqual({ frm: true, stats: true, bouton: 'frm', lien: '#admin?s=statistiques' });
    expect(r.ailleurs).toBe(false);
    expect(r.retour).toBe('stats');
  });
});

test.describe('Admin → Points d’étape en cours de validation (04/11/2026)', () => {
  test('liste les demandes, « Pas encore » exige un mot, valider appelle porte_traiter à la place du parrain', async ({ page }) => {
    await ouvrir(page);
    const r = await page.evaluate(async () => {
      document.getElementById('lock').style.display = 'none';
      document.getElementById('app').style.display = 'grid';
      window.__booted = true; EST_ADMIN = true; APERCU = null;
      document.querySelectorAll('nav.tabs [data-v="admin"]').forEach(x => x.hidden = false);
      SBUSER = { id: 'u1', email: 'admin@test.invalid' };
      let attente = [{ membre_id: 777, nom: 'Léa TEST', porte: 'porte1', demande_le: new Date(Date.now() - 3 * 864e5).toISOString(), resume: [{ id: '1.1', t: 'Cursus' }], validateur: 'Paul PARRAIN' }];
      window.__appels = [];
      SB = { rpc: async (nom, args) => { window.__appels.push([nom, args]);
        if (nom === 'portes_en_attente_admin') return { data: attente, error: null };
        if (nom === 'porte_traiter') { attente = []; return { data: null, error: null }; }
        return { data: [], error: null }; } };
      showTab('admin'); curTab = 'admin'; showAdminSub('pte');
      await new Promise(r => setTimeout(r, 50));
      const texte = document.getElementById('pteListe').textContent;
      const badge = document.getElementById('pteBadge').textContent;
      document.querySelector('[data-ptenon="0"]').click();
      const err = document.querySelector('#pteListe .alr-err').textContent;
      document.querySelector('#pteListe .mi-mot').value = 'Bravo Léa !';
      document.querySelector('[data-pteok="0"]').click();
      await new Promise(r => setTimeout(r, 80));
      const appel = window.__appels.find(a => a[0] === 'porte_traiter');
      return { texte, badge, err, appel, apres: document.getElementById('pteListe').textContent, lien: hashFor('admin') };
    });
    expect(r.texte).toContain('Léa TEST');
    expect(r.texte).toContain('Paul PARRAIN');
    expect(r.texte).toContain('3 jours');
    expect(r.badge).toBe('1');
    expect(r.err).toContain('Dis en un mot');
    expect(r.appel[1]).toEqual({ p_membre: 777, p_porte: 'porte1', p_ok: true, p_mot: 'Bravo Léa !' });
    expect(r.apres).toContain('Aucun point d’étape en attente');
    expect(r.lien).toBe('#admin?s=points-d-etape-en-cours-de-validation');
  });
});

test.describe('Nouvelles données disponibles (04/11/2026)', () => {
  test('une date de mise à jour plus récente affiche la fenêtre ; « Plus tard » la ferme ; rien sinon', async ({ page }) => {
    await ouvrir(page);
    const r = await page.evaluate(async () => {
      SBUSER = { id: 'u1' };
      let maj = '2026-11-05T10:00:00+00:00';
      SB = { from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { maj, payload: { a: 1 } }, error: null }) }) }) }) };
      await chargerDonnees();
      const charge = { src: DONNEES_SRC, maj: DONNEES_MAJ };
      const pareil = await verifierFraicheur(true);
      maj = '2026-11-05T16:17:00+00:00';
      const neuf = await verifierFraicheur(true);
      const visible = document.getElementById('majDispo').classList.contains('on');
      document.querySelector('[data-majplus]').click();
      const ferme = !document.getElementById('majDispo').classList.contains('on');
      const encore = await verifierFraicheur(true);   // même mise à jour ignorée : pas de nouvelle fenêtre
      return { charge, pareil, neuf, visible, ferme, encore };
    });
    expect(r.charge).toEqual({ src: 'donnees_reseau', maj: '2026-11-05T10:00:00+00:00' });
    expect(r.pareil).toBe(false);
    expect(r.neuf).toBe(true);
    expect(r.visible).toBe(true);
    expect(r.ferme).toBe(true);
    expect(r.encore).toBe(false);
  });
});

test.describe('Admin → Activité : Portail Web et MCP (04/11/2026)', () => {
  test('Activité regroupe Portail Web et MCP ; les adresses restent valables', async ({ page }) => {
    await ouvrir(page);
    const r = await page.evaluate(() => {
      document.getElementById('lock').style.display = 'none';
      document.getElementById('app').style.display = 'grid';
      window.__booted = true; EST_ADMIN = true;
      document.querySelectorAll('nav.tabs [data-v="admin"]').forEach(x => x.hidden = false);
      const haut = [...document.querySelectorAll('#adminSub button')].map(b => b.dataset.s);
      const dans = [...document.querySelectorAll('#actiSub button')].map(b => b.textContent);
      showTab('admin'); curTab = 'admin'; showAdminSub('act');
      const web = { grp: document.getElementById('sv-acti').classList.contains('on'), act: document.getElementById('sv-act').classList.contains('on'), bouton: document.querySelector('#adminSub button.on').dataset.s, lien: hashFor('admin') };
      showAdminSub('mbr'); showAdminSub('acti');
      const retour = curSub;
      return { haut, dans, web, retour, ancien: SLUG_ADMIN['activite'], mcp: SLUG_ADMIN['mcp'] };
    });
    expect(r.haut).toContain('acti');
    expect(r.haut).not.toContain('mcp');
    expect(r.haut).not.toContain('act');
    expect(r.dans).toEqual(['Portail Web', 'MCP']);
    expect(r.web).toEqual({ grp: true, act: true, bouton: 'acti', lien: '#admin?s=portail-web' });
    expect(r.retour).toBe('act');
    expect(r.ancien).toBe('acti');
    expect(r.mcp).toBe('mcp');
  });
});

test.describe('Admin → fiche « Qui voit quoi dans Kairos ? » (05/11/2026)', () => {
  test('5 colonnes, accueil, onglets, fiches comptées par rayon, contenus réservés', async ({ page }) => {
    const erreurs = await ouvrir(page);
    const r = await page.evaluate(() => {
      document.getElementById('lock').style.display = 'none';
      document.getElementById('app').style.display = 'grid';
      window.__booted = true;
      CONTENU = Object.assign({}, CONTENU || {}, {
        pages: { a:{t:'A'}, b:{t:'Obligations'}, c:{t:'Société'}, d:{t:'R1'}, e:{t:'ESP'} },
        fiches: [ { t:'Administratif & statut', pages:['a','b','c'] }, { t:'Rendez-vous clients', pages:['d'] }, { t:'Habilitations & examens', pages:['e'] } ],
        fiches_acces: { debut_rayons:['Administratif & statut'], sauf:['b'], debut:['e'], adman:['c'] } });
      RC_ADMINS = new Set(['admin@test.invalid']); ADH.add(1); ADH.add(2);
      ACT = [
        { membre_id: 1, nom: 'Zoé Nouvelle', emails: ['z@test.invalid'], parcours: { statut: 'ROLE_NEOMAN' }, portes: {} },
        { membre_id: 2, nom: 'Bruno Validé', emails: ['b@test.invalid'], parcours: { statut: 'ROLE_NEOMAN' }, portes: { porte1: { statut: 'validee' } } },
        { membre_id: 3, nom: 'Anne Sanscotis', emails: ['a@test.invalid'], parcours: null, portes: {} },
        { membre_id: 4, nom: 'Chef Admin', emails: ['ADMIN@test.invalid'], parcours: { statut: 'ROLE_BEMAN' }, portes: {} },
        { membre_id: 5, nom: 'Ada Man', emails: ['m@test.invalid'], parcours: { statut: 'ROLE_ADMAN' }, portes: {} } ];
      showRecapAcces();
      const card = document.getElementById('psheetCard');
      const tips = [...card.querySelectorAll('table')[0].querySelectorAll('th.rc-col')].map(th => th.title);
      const lignes = [...card.querySelectorAll('table')].map(tb => [...tb.querySelectorAll('tr')].map(tr => [...tr.children].map(c => c.textContent.trim())));
      return { tips, titre: card.querySelector('h1').textContent, h2: [...card.querySelectorAll('h2')].map(x => x.textContent), lignes, ouvert: document.getElementById('psheet').classList.contains('on') };
    });
    expect(erreurs).toEqual([]);
    expect(r.ouvert).toBe(true);
    expect(r.titre).toContain('Qui voit quoi');
    expect(r.tips).toEqual([
      '1 compte Kairos :\nAnne Sanscotis',
      '1 compte Kairos :\nZoé Nouvelle (NEOMAN)',
      '1 compte Kairos :\nBruno Validé (NEOMAN)',
      '1 compte Kairos :\nAda Man (ADMAN)',
      '1 compte Kairos :\nChef Admin (BEMAN)' ]);
    expect(r.h2).toEqual(['🏠 Page d’accueil', '🗂 Onglets', '📚 Fiches pratiques', '🚀 Contenus réservés']);
    const fiches = r.lignes[2];
    expect(fiches[0].slice(1)).toEqual(['Sans cotisation1 👤', 'Avec cotisation1 👤', 'Phase 1 validéeou BEMAN1 👤', 'Phases 2-3 validéesou ADMAN1 👤', 'Admins1 👤']);
    expect(fiches[1]).toEqual(['Administratif & statut', '1 / 3', '1 / 3', '2 / 3', '3 / 3', '3 / 3']);
    expect(fiches[2]).toEqual(['Rendez-vous clients', '🔒 section fermée', '🔒 section fermée', '1 / 1', '1 / 1', '1 / 1']);
    expect(fiches[4]).toEqual(['Total', '2 / 5', '2 / 5', '4 / 5', '5 / 5', '5 / 5']);
    expect(r.lignes[1].find(l => l[0].includes('Admin ('))).toEqual([expect.stringContaining('Admin'), '—', '—', '—', '—', '✅']);
  });

  test('adresse partageable : #admin?s=portail-web&fiche=qui-voit-quoi ouvre la fiche sur Activité › Portail Web', async ({ page }) => {
    const erreurs = await ouvrir(page);
    const r = await page.evaluate(async () => {
      document.getElementById('lock').style.display = 'none';
      document.getElementById('app').style.display = 'grid';
      window.__booted = true;
      EST_ADMIN = true; document.querySelectorAll('[data-v="admin"]').forEach(b => b.hidden = false);
      CONTENU = Object.assign({}, CONTENU || {}, { pages:{ a:{t:'A'} }, fiches:[{ t:'Outils & organisation', pages:['a'] }], fiches_acces:{ debut_rayons:['Outils & organisation'] } });
      history.replaceState(null, '', '#admin?s=portail-web&fiche=qui-voit-quoi'); routeHash();
      await new Promise(f => setTimeout(f, 50));
      const arrivee = { tab: curTab, sub: curSub, ouvert: document.getElementById('psheet').classList.contains('on'), titre: document.querySelector('#psheetCard h1').textContent };
      closePage(); await new Promise(f => setTimeout(f, 50));
      const ferme = location.hash;
      showRecapAcces(); await new Promise(f => setTimeout(f, 50));
      return { arrivee, ferme, rouvert: location.hash };
    });
    expect(erreurs).toEqual([]);
    expect(r.arrivee).toMatchObject({ tab: 'admin', sub: 'act', ouvert: true });
    expect(r.arrivee.titre).toContain('Qui voit quoi');
    expect(r.ferme).toBe('#admin?s=portail-web');
    expect(r.rouvert).toBe('#admin?s=portail-web&fiche=qui-voit-quoi');
  });
});

test.describe('Ressources → Pour aller plus loin → Supports Cristalliance Avenir (04/11/2026, refonte du 26/11/2026)', () => {
  // 05/11/2026 : le catalogue n'est plus dans la page, il est lu dans la table supports_vieplus (RLS).
  // Le test simule la base avec quelques lignes.
  test('sous-rubrique de Ressources, catalogue lu en base, articles 9 mis en avant, filtres, tri et encadré', async ({ page }) => {
    const erreurs = await ouvrir(page);
    const r = await page.evaluate(async () => {
      document.getElementById('lock').style.display = 'none';
      document.getElementById('app').style.display = 'grid';
      window.__booted = true;
      const L = (isin, nom, famille, p5, sri, sfdr, labels) => ({ isin, nom, famille, categorie:'', theme:'', zone:'Monde', societe:'SGP',
        perf_1an: 1, perf_3ans: 2, perf_5ans: p5, morningstar: 4, sri, sfdr, labels, contrat:'Cristalliance Avenir', donnees_au:'2026-11-26', source:'espaceclient.suravenir.fr' });
      const LIGNES = [
        L('FR1459ABH750','Exceltis Rendement Decembre 2026','Produit structuré',null,5,null,null),
        L('LU0826452848','DWS Invest II Gbl Eq Hi Conv. LC','Actions',108.98,4,8,null),
        L('LU1876459303','Axiom European Banks Equity RC EUR(v)','Actions',231.16,5,8,null),
        L('LU0280435388','Pictet Clean Energy Transition P EUR Acc','Actions',41.95,5,9,'Towards Sustainability'),
        L('LU0054578231','BGF Systematic Global SmallCap A2 USD','Actions',50.65,4,9,null),
      ];
      let lues = 0;
      SB = { from: (tb) => ({ select: async () => { lues++; return tb === 'supports_vieplus' ? { data: LIGNES, error: null } : { data: [], error: null }; } }) };
      SBUSER = { id: 'test' };
      EST_ADMIN = false; PARCOURS = { statut: 'ROLE_BEMAN' };
      showTab('res'); curTab = 'res'; showResSub('plus');
      const ferme = { classe: document.getElementById('sr-plus').classList.contains('rp-ferme'), bouton: document.querySelector('#resSub button[data-s="plus"]').textContent, lues, texte: document.getElementById('rpLock').textContent };
      PARCOURS = { statut: 'ROLE_ADMAN' };
      CONTENU = Object.assign({}, CONTENU || {}, { allocations_reco: { n:'Prénom Nom', p:'Prénom', d:'https://discord.com/channels/1/2', date:'05/11/2026', r:[['Énergie propre','⚡','LU0280435388']] } });
      const admin = [...document.querySelectorAll('#adminSub button, #v-admin nav button')].map(b => b.textContent);
      const res = [...document.querySelectorAll('#resSub button')].map(b => b.dataset.s);
      const dans = [...document.querySelectorAll('#resPlusSub button')].map(b => b.textContent);
      showTab('res'); curTab = 'res'; showResSub('plus');
      await vpLoad();
      const vu = { plus: document.getElementById('sr-plus').classList.contains('on'), lien: hashFor('res') };
      const intro = document.getElementById('vpIntro').textContent;
      const total = document.querySelectorAll('#vpBody tr').length;
      const exc = VP.l.find(x => x.isin === 'FR1459ABH750');
      const encadre = document.getElementById('rpPre').textContent;
      document.getElementById('vpQ').value = 'LU0826452848';
      document.getElementById('vpQ').dispatchEvent(new Event('input', { bubbles: true }));
      const dws = [...document.querySelectorAll('#vpBody tr')].map(t => t.textContent);
      document.getElementById('vpQ').value = '';
      document.getElementById('vpSfdr').value = '9';
      document.getElementById('vpSfdr').dispatchEvent(new Event('change', { bubbles: true }));
      const a9 = document.querySelectorAll('#vpBody tr.vp-r9').length === document.querySelectorAll('#vpBody tr').length ? document.querySelectorAll('#vpBody tr').length : -1;
      document.getElementById('vpSfdr').value = '';
      document.querySelector('.vp-tbl th[data-vpt="p5"]').click();
      const premier = document.querySelector('#vpBody tr td b').textContent;
      showResSub('sim');
      const ailleurs = document.getElementById('sr-plus').classList.contains('on');
      return { ferme, admin, res, dans, vu, intro, total, exc, encadre, dws, a9, premier, ailleurs, lues, slug: RS_SLUG_INV['pour-aller-plus-loin'] };
    });
    expect(erreurs).toEqual([]);
    expect(r.admin.join(' ')).not.toContain('Supports Vie Plus');
    expect(r.admin.join(' ')).not.toContain('Supports Cristalliance Avenir');
    expect(r.ferme.classe).toBe(true);                // BEMAN : rubrique fermée (règle du 05/11/2026)
    expect(r.ferme.bouton).toContain('🔒');
    expect(r.ferme.lues).toBe(0);
    expect(r.ferme.texte).toContain('s’ouvre au passage ADMAN');
    expect(r.ferme.texte).not.toContain('Vie Plus');   // rien sur le contenu (05/11/2026)                     // rien n'est lu en base tant que c'est fermé
    expect(r.res).toEqual(['sim', 'doc', 'plus']);
    expect(r.dans).toEqual(['Supports Cristalliance Avenir', 'Supports PERtinence Retraite']);
    expect(r.vu).toEqual({ plus: true, lien: '#ressources?s=pour-aller-plus-loin' });
    expect(r.intro).not.toContain('Quantalys');           // 26/11/2026 : source unique, l'export de l'assureur
    expect(r.intro).toContain('2 fonds article 9');
    expect(r.total).toBe(5);
    expect(r.lues).toBe(1);                           // une seule lecture en base
    expect(r.exc).toMatchObject({ nom: 'Exceltis Rendement Decembre 2026', fam: 'Produit structuré', sri: 5 });
    expect(r.encadre).toContain('Prénom Nom');
    expect(r.encadre).toContain('en date du 05/11/2026');
    expect(r.encadre).toContain('Pictet Clean Energy');
    expect(r.dws).toHaveLength(1);
    expect(r.dws[0]).toContain('+109,0 %');
    expect(r.dws[0]).toContain('Art. 8');
    expect(r.a9).toBe(2);
    expect(r.premier).toBe('Axiom European Banks Equity RC EUR(v)');
    expect(r.ailleurs).toBe(false);
    expect(r.slug).toBe('plus');
  });

  // 26/11/2026 : source unique (export de l'assureur), Morningstar, colonnes au choix mémorisées par membre.
  async function poserVP(page) {
    return page.evaluate(async () => {
      document.getElementById('lock').style.display = 'none';
      document.getElementById('app').style.display = 'grid';
      window.__booted = true;
      try { localStorage.removeItem('kairos_vpc'); } catch (e) {}
      VPC = null; VP = null; VP_ETAT = '';
      const L = (isin, nom, famille, ms, pea, extra) => Object.assign({ isin, nom, famille, categorie:'Actions International Gdes Cap. Mixte', theme:'Cœur de portefeuille', zone:'Monde', societe:'SGP',
        perf_1an: 1, perf_3ans: 2, perf_5ans: 3, perf_2025: 12.5, morningstar: ms, sri: 4, sfdr: 8, labels: null, pea, vol_1an: 14.45, frais_gestion: 1.6, actif_net: 95639551.48, devise:'EUR',
        vl: 359.81, vl_date:'2026-11-24', date_fin_entrees: null, contrat:'Cristalliance Avenir', donnees_au:'2026-11-26', source:'espaceclient.suravenir.fr' }, extra || {});
      const LIGNES = [
        L('FR0000000001','Fonds Cinq Etoiles','Actions',5,true),
        L('FR0000000002','Fonds Quatre Etoiles','Actions',4,false,{ labels:'Label ISR · Relance' }),
        L('FR0000000003','Fonds Deux Etoiles','Obligataire',2,false,{ frais_gestion: 0.85, actif_net: 1742662902.73 }),
        L('FR0000000004','Fonds Daté Sans Note','Obligataire daté',null,null,{ date_fin_entrees:'2026-12-31', perf_2025: null }),
      ];
      window.__etat = { vpc: null }; window.__sync = 0; window.__upserts = [];
      SB = { from: (tb) => tb === 'supports_vieplus'
        ? { select: async () => ({ data: LIGNES, error: null }) }
        : { select: () => ({ maybeSingle: async () => ({ data: { donnees: window.__etat }, error: null }) }), upsert: async (x) => { window.__upserts.push(x); return { error: null }; } } };
      SBUSER = { id: 'test' };
      EST_ADMIN = false; PARCOURS = { statut: 'ROLE_ADMAN' };
      planSync = () => { window.__sync++; };
      showTab('res'); curTab = 'res'; showResSub('plus');
      await vpLoad();
    });
  }
  const tetes = () => [...document.querySelectorAll('#vpHead th')].map(t => t.textContent);

  test('source affichée en tête avec sa date, Morningstar dans le tableau, filtres étoiles et PEA', async ({ page }) => {
    const erreurs = await ouvrir(page);
    await poserVP(page);
    const r = await page.evaluate(() => {
      const tetes = [...document.querySelectorAll('#vpHead th')].map(t => t.textContent);
      const src = document.getElementById('vpSrc');
      const lignes = () => [...document.querySelectorAll('#vpBody tr')].map(t => t.textContent);
      const tout = lignes();
      const pose = (id, v) => { const e = document.getElementById(id); if (e.type === 'checkbox') e.checked = v; else e.value = v; e.dispatchEvent(new Event('change', { bubbles: true })); };
      pose('vpMs', '4'); const quatrePlus = lignes().length;
      pose('vpMs', '0'); const nonNotes = lignes();
      pose('vpMs', ''); pose('vpPea', true); const pea = lignes();
      pose('vpPea', false);
      document.querySelector('.vp-tbl th[data-vpt="ms"]').click();
      const premier = document.querySelector('#vpBody tr td b').textContent, dernier = [...document.querySelectorAll('#vpBody tr td b')].pop().textContent;
      return { tetes, srcVisible: !src.hidden && getComputedStyle(src).display !== 'none', src: src.textContent, h2: document.querySelector('#rp-vieplus h2').textContent,
        intro: document.getElementById('vpIntro').textContent, tout, quatrePlus, nonNotes, pea, premier, dernier, quantalys: document.getElementById('rp-vieplus').textContent.includes('Quantalys') };
    });
    expect(erreurs).toEqual([]);
    expect(r.h2).toBe('Supports Cristalliance Avenir');
    expect(r.srcVisible).toBe(true);
    expect(r.src).toContain('Source : espaceclient.suravenir.fr');
    expect(r.src).toContain('26/11/2026');
    expect(r.tetes).toEqual(['Support', 'Famille', 'Zone', 'Société de gestion', 'SRI', 'Morningstar', '1 an', '3 ans', '5 ans', 'SFDR']);
    expect(r.quantalys).toBe(false);
    expect(r.intro).toContain('3 notés par Morningstar');
    expect(r.tout.find(t => t.includes('Fonds Cinq Etoiles'))).toContain('★★★★★');
    expect(r.tout.find(t => t.includes('Fonds Deux Etoiles'))).toContain('★★☆☆☆');
    expect(r.tout.find(t => t.includes('Fonds Daté Sans Note'))).toContain('Entrées jusqu’au 31/12/2026');
    expect(r.quatrePlus).toBe(2);
    expect(r.nonNotes).toHaveLength(1);
    expect(r.nonNotes[0]).toContain('Fonds Daté Sans Note');
    expect(r.pea).toHaveLength(1);
    expect(r.pea[0]).toContain('Fonds Cinq Etoiles');
    expect(r.premier).toBe('Fonds Cinq Etoiles');          // tri Morningstar : les mieux notés d'abord
    expect(r.dernier).toBe('Fonds Daté Sans Note');        // les non notés en dernier
  });

  test('colonnes au choix : toutes les données de l’export, choix mémorisé sur le compte et repris d’un autre appareil', async ({ page }) => {
    const erreurs = await ouvrir(page);
    await poserVP(page);
    const r = await page.evaluate(async () => {
      const tetes = () => [...document.querySelectorAll('#vpHead th')].map(t => t.textContent);
      const pan = document.getElementById('vpColPan'), bt = document.getElementById('vpColBtn');
      const ferme = pan.hidden;
      bt.click();
      const ouvert = !pan.hidden, cases = pan.querySelectorAll('input[data-vpcol]').length, groupes = [...pan.querySelectorAll('legend')].map(x => x.textContent);
      const coche = (k, v) => { const c = pan.querySelector('input[data-vpcol="' + k + '"]'); c.checked = v; c.dispatchEvent(new Event('change', { bubbles: true })); };
      coche('fg', true); coche('a25', true); coche('an', true); coche('pea', true); coche('zone', false);
      const apres = tetes();
      const l1 = [...document.querySelectorAll('#vpBody tr')].find(t => t.textContent.includes('Fonds Cinq Etoiles')).textContent;
      const l3 = [...document.querySelectorAll('#vpBody tr')].find(t => t.textContent.includes('Fonds Deux Etoiles')).textContent;
      const local = JSON.parse(localStorage.getItem('kairos_vpc')), envoye = etatLocal().vpc, sync = window.__sync, panneauOuvert = !pan.hidden;
      const compteur = document.getElementById('vpColN').textContent, bouton = bt.textContent;
      // le choix survit à un rechargement des données
      VP = null; VP_ETAT = ''; await vpLoad(); const recharge = tetes();
      pan.querySelector('[data-vpc="tout"]').click(); const tout = tetes().length;
      pan.querySelector('[data-vpc="defaut"]').click(); const defaut = tetes(), casesDefaut = pan.querySelectorAll('input[data-vpcol]:checked').length;
      pan.querySelector('[data-vpc="fermer"]').click(); const referme = pan.hidden;
      // un choix plus récent fait sur un autre appareil est repris à la synchronisation ; un plus ancien est ignoré
      window.__etat = { vpc: { t: '2099-01-01T00:00:00.000Z', c: ['pea', 'ms', 'inconnue'] } };
      await syncPull(); const autre = tetes();
      window.__etat = { vpc: { t: '2000-01-01T00:00:00.000Z', c: ['fam'] } };
      await syncPull(); const ancien = tetes();
      const pousse = (window.__upserts.pop() || {}).donnees;
      return { ferme, ouvert, cases, total: VP_DEF.length, groupes, apres, l1, l3, local, envoye, sync, panneauOuvert, compteur, bouton, recharge, tout, defaut, casesDefaut, referme, autre, ancien, pousse,
        colonnesBase: VP_DEF.map(c => c[1]) };
    });
    expect(erreurs).toEqual([]);
    expect(r.ferme).toBe(true);
    expect(r.ouvert).toBe(true);
    expect(r.cases).toBe(r.total);
    expect(r.total).toBeGreaterThanOrEqual(55);
    expect(r.groupes).toEqual(['Identité', 'Risque et notation', 'Performances glissantes', 'Performances annuelles', 'Valorisation et frais', 'Dates', 'Éligibilités', 'Options de gestion', 'Durabilité']);
    // toutes les colonnes de l'export sont proposées
    for (const c of ['morningstar', 'perf_10ans', 'perf_2019', 'vol_5ans', 'sharpe', 'vl', 'actif_net', 'frais_gestion', 'date_fin_entrees', 'pea_pme', 'fourgous', 'stop_loss_depart', 'reequilibrage_arrivee', 'taxonomie', 'pai', 'classification_amf'])
      expect(r.colonnesBase).toContain(c);
    expect(r.apres).toEqual(['Support', 'Famille', 'Société de gestion', 'SRI', 'Morningstar', '1 an', '3 ans', '5 ans', '2025', 'Actif net', 'Frais gestion', 'PEA', 'SFDR']);
    expect(r.l1).toContain('+12,5 %');
    expect(r.l1).toContain('95,6 M€');
    expect(r.l1).toContain('1,6 %');
    expect(r.l1).toContain('Oui');
    expect(r.l3).toContain('1,74 Md€');
    expect(r.l3).toContain('0,85 %');
    expect(r.local.c).toEqual(['fam', 'sgp', 'sri', 'ms', 'p1', 'p3', 'p5', 'a25', 'an', 'fg', 'pea', 'sfdr']);
    expect(r.envoye.c).toEqual(r.local.c);                 // part dans etat.donnees : le choix suit le compte
    expect(r.sync).toBeGreaterThanOrEqual(5);              // chaque case déclenche l'enregistrement
    expect(r.panneauOuvert).toBe(true);                    // cocher ne referme pas le panneau
    expect(r.compteur).toContain('12 colonnes affichées sur ' + r.total);
    expect(r.bouton).toContain('(12)');
    expect(r.recharge).toEqual(r.apres);
    expect(r.tout).toBe(r.total + 1);
    expect(r.defaut).toEqual(['Support', 'Famille', 'Zone', 'Société de gestion', 'SRI', 'Morningstar', '1 an', '3 ans', '5 ans', 'SFDR']);
    expect(r.casesDefaut).toBe(9);
    expect(r.referme).toBe(true);
    expect(r.autre).toEqual(['Support', 'Morningstar', 'PEA']);   // ordre du catalogue, clé inconnue écartée
    expect(r.ancien).toEqual(['Support', 'Morningstar', 'PEA']);
    expect(r.pousse.vpc.c).toEqual(['pea', 'ms', 'inconnue']);
  });

  test('deux contrats : PERtinence Retraite lu dans sa propre table, filtres remis à zéro, colonnes conservées, encadré sur Cristalliance', async ({ page }) => {
    const erreurs = await ouvrir(page);
    await poserVP(page);
    const r = await page.evaluate(async () => {
      const tables = [];
      const PER = [1, 2].map(i => ({ isin: 'LU000000000' + i, nom: 'Fonds PER ' + i, famille: i === 1 ? 'Immobilier' : 'Actions', categorie: '', theme: '', zone: i === 1 ? 'Japon' : 'Monde', societe: 'SGP',
        perf_1an: 1, perf_3ans: 2, perf_5ans: 3, morningstar: 3, sri: 3 + i, sfdr: 8, labels: null, pea: false, contrat: 'PERtinence Retraite', donnees_au: '2026-11-26', source: 'espaceclient.suravenir.fr' }));
      const base = SB.from;
      SB = { from: (tb) => { tables.push(tb); return tb === 'supports_pertinence' ? { select: async () => ({ data: PER, error: null }) } : base(tb); } };
      CONTENU = Object.assign({}, CONTENU || {}, { allocations_reco: { n: 'Prénom Nom', p: 'Prénom', d: 'https://discord.com/channels/1/2', date: '05/11/2026', r: [['Test', '⚡', 'FR0000000001']] } });
      buildRpPre();
      const boutons = [...document.querySelectorAll('#resPlusSub button')].map(b => b.textContent);
      document.getElementById('vpColBtn').click();
      const c = document.querySelector('#vpColPan input[data-vpcol="fg"]'); c.checked = true; c.dispatchEvent(new Event('change', { bubbles: true }));
      document.getElementById('vpQ').value = 'Cinq'; document.getElementById('vpQ').dispatchEvent(new Event('input', { bubbles: true }));
      document.getElementById('vpFam').value = 'Actions'; document.getElementById('vpFam').dispatchEvent(new Event('change', { bubbles: true }));
      const avant = document.querySelectorAll('#vpBody tr').length;
      document.querySelector('#resPlusSub button[data-rp="per"]').click();
      await vpLoad();
      const per = { titre: document.getElementById('vpTitre').textContent, on: document.querySelector('#resPlusSub button.on').dataset.rp, lignes: [...document.querySelectorAll('#vpBody tr td b')].map(x => x.textContent),
        intro: document.getElementById('vpIntro').textContent, src: document.getElementById('vpSrc').textContent, q: document.getElementById('vpQ').value, fam: document.getElementById('vpFam').value,
        familles: [...document.getElementById('vpFam').options].map(o => o.value), zones: [...document.getElementById('vpZone').options].map(o => o.value),
        tetes: [...document.querySelectorAll('#vpHead th')].map(t => t.textContent), compte: document.getElementById('vpCount').textContent };
      const lus = tables.filter(t => t.startsWith('supports_')).slice();
      document.querySelector('#resPlusSub button[data-rp="vieplus"]').click();
      const retour = { titre: document.getElementById('vpTitre').textContent, n: document.querySelectorAll('#vpBody tr').length, relu: tables.filter(t => t.startsWith('supports_')).length - lus.length,
        familles: [...document.getElementById('vpFam').options].map(o => o.value) };
      document.querySelector('#resPlusSub button[data-rp="per"]').click();
      document.querySelector('#rpPre [data-rp-isin]').click();
      const reco = { titre: document.getElementById('vpTitre').textContent, lignes: [...document.querySelectorAll('#vpBody tr td b')].map(x => x.textContent) };
      return { boutons, avant, per, lus, retour, reco };
    });
    expect(erreurs).toEqual([]);
    expect(r.boutons).toEqual(['Supports Cristalliance Avenir', 'Supports PERtinence Retraite']);
    expect(r.avant).toBe(1);
    expect(r.per.titre).toBe('Supports PERtinence Retraite');
    expect(r.per.on).toBe('per');
    expect(r.per.lignes).toEqual(['Fonds PER 2', 'Fonds PER 1']);   // ordre des familles : Actions avant Immobilier
    expect(r.per.intro).toContain('Contrat PERtinence Retraite : les 2 supports');
    expect(r.per.src).toContain('espaceclient.suravenir.fr');
    expect(r.per.q).toBe('');                                      // filtres remis à zéro
    expect(r.per.fam).toBe('');
    expect(r.per.familles).toEqual(['', 'Actions', 'Immobilier']);   // listes refaites pour ce contrat
    expect(r.per.zones).toEqual(['', 'Japon', 'Monde']);
    expect(r.per.tetes).toContain('Frais gestion');                // le choix de colonnes vaut pour les deux contrats
    expect(r.per.compte).toBe('2 supports sur 2');
    expect(r.lus).toEqual(['supports_pertinence']);                // Cristalliance était déjà lu : seule la table du PER est demandée
    expect(r.retour.titre).toBe('Supports Cristalliance Avenir');
    expect(r.retour.n).toBe(4);
    expect(r.retour.relu).toBe(0);                                 // chaque catalogue n'est lu qu'une fois
    expect(r.retour.familles).toEqual(['', 'Actions', 'Obligataire', 'Obligataire daté']);
    expect(r.reco.titre).toBe('Supports Cristalliance Avenir');    // une recommandation ramène sur Cristalliance
    expect(r.reco.lignes).toEqual(['Fonds Cinq Etoiles']);
  });

  test('supports recommandés : en tête du listing, étiquetés VI / VP / ESG, description à déplier, filtre, et rien sans liste', async ({ page }) => {
    const erreurs = await ouvrir(page);
    await poserVP(page);
    const r = await page.evaluate(() => {
      const noms = () => [...document.querySelectorAll('#vpBody tr td b')].map(x => x.textContent);
      const sans = { noms: noms(), filtre: document.getElementById('vpRecLbl').hidden, legende: document.getElementById('vpRecLeg').hidden, reco: document.querySelectorAll('#vpBody tr.vp-reco').length };
      CONTENU = Object.assign({}, CONTENU || {}, { allocations_reco: { n: 'Prénom Nom', p: 'Prénom', d: 'https://discord.com/channels/1/2', date: '05/11/2026', r: [],
        liste: { date: '26/11/2026', g: [{ k: 'VI', t: 'Versement initial', isins: ['FR0000000003', 'FR0000000099'] }, { k: 'VP', t: 'Versements programmés', isins: ['FR0000000004'] }, { k: 'ESG · VP', t: 'Profil ESG, versements programmés', isins: ['FR0000000004'] }],
          note: { FR0000000004: 'TECH' }, desc: { FR0000000003: 'Fonds <b>obligataire</b> de test.' } } } });
      buildVieplus();
      const avec = { noms: noms(), filtre: document.getElementById('vpRecLbl').hidden, legende: document.getElementById('vpRecLeg').textContent, reco: document.querySelectorAll('#vpBody tr.vp-reco').length,
        l1: document.querySelector('#vpBody tr').textContent, l2: document.querySelectorAll('#vpBody tr')[1].textContent, desc: document.querySelector('#vpBody .vp-desc p').innerHTML, ouvert: document.querySelector('#vpBody .vp-desc').open };
      document.querySelector('.vp-tbl th[data-vpt="ms"]').click(); const triMs = noms();
      document.querySelector('.vp-tbl th[data-vpt="nom"]').click(); const triNom = noms();
      const c = document.getElementById('vpRec'); c.checked = true; c.dispatchEvent(new Event('change', { bubbles: true }));
      const seuls = { noms: noms(), compte: document.getElementById('vpCount').textContent };
      return { sans, avec, triMs, triNom, seuls };
    });
    expect(erreurs).toEqual([]);
    expect(r.sans.filtre).toBe(true);                               // sans liste en base : rien ne change
    expect(r.sans.legende).toBe(true);
    expect(r.sans.reco).toBe(0);
    expect(r.avec.noms).toEqual(['Fonds Deux Etoiles', 'Fonds Daté Sans Note', 'Fonds Cinq Etoiles', 'Fonds Quatre Etoiles']);   // ordre des allocations, puis le reste
    expect(r.avec.reco).toBe(2);                                    // un ISIN absent du catalogue est ignoré
    expect(r.avec.filtre).toBe(false);
    expect(r.avec.legende).toContain('les 2 supports recommandés par Prénom Nom');
    expect(r.avec.legende).toContain('allocations du 26/11/2026');
    expect(r.avec.legende).toContain('VI Versement initial');
    expect(r.avec.l1).toContain('⭐ Recommandé par Prénom VI');
    expect(r.avec.l2).toContain('VP');
    expect(r.avec.l2).toContain('ESG · VP · TECH');                  // la précision (TECH, US…) suit l'étiquette ESG
    expect(r.avec.desc).toBe('Fonds &lt;b&gt;obligataire&lt;/b&gt; de test.');   // texte de la base échappé
    expect(r.avec.ouvert).toBe(false);
    expect(r.triMs.slice(0, 2)).toEqual(['Fonds Deux Etoiles', 'Fonds Daté Sans Note']);   // un tri garde les recommandés en haut, triés entre eux
    expect(r.triMs.slice(2)).toEqual(['Fonds Cinq Etoiles', 'Fonds Quatre Etoiles']);
    expect(r.triNom.slice(0, 2)).toEqual(['Fonds Daté Sans Note', 'Fonds Deux Etoiles']);
    expect(r.seuls.noms).toHaveLength(2);
    expect(r.seuls.compte).toBe('2 supports sur 4');
  });

  test('les données des supports n’apparaissent pas en clair dans la page (audit)', () => {
    const idx = lire('index.html');
    expect(idx).not.toContain('LU0826452848');
    expect(idx).not.toContain('CRISTALLIANCE');
    expect(idx).not.toContain('Audrain');        // encadré « Allocations types » : lu en base (05/11/2026)
    expect(idx).not.toContain('LU2466448532');   // recommandations : lues en base
    expect(idx).not.toContain('const VP_ENC');   // plus aucun catalogue intégré à la page (05/11/2026)
  });
});


test.describe('Supports des contrats : retirés et import depuis l’admin (26/11/2026)', () => {
  const LIGNE = (isin, nom, famille, extra) => Object.assign({ isin, nom, famille, categorie: 'Actions International Gdes Cap. Mixte', theme: 'Cœur de portefeuille', zone: 'Monde', societe: 'SGP',
    perf_1an: 1, perf_3ans: 2, perf_5ans: 3, morningstar: 3, sri: 4, sfdr: 8, labels: null, pea: false, frais_gestion: 1.6, date_fin_entrees: null, date_fermeture: null,
    contrat: 'Cristalliance Avenir', donnees_au: '2026-11-26', source: 'espaceclient.suravenir.fr', retire_le: null }, extra || {});

  test('un support retiré du contrat est masqué par défaut ; « Afficher les retirés » le montre en gris, en bas ; lecture par pages de 1 000', async ({ page }) => {
    const erreurs = await ouvrir(page);
    const r = await page.evaluate(async (LIGNE_SRC) => {
      const LIGNE = new Function('return ' + LIGNE_SRC)();
      document.getElementById('lock').style.display = 'none'; document.getElementById('app').style.display = 'grid'; window.__booted = true;
      try { localStorage.removeItem('kairos_vpc'); } catch (e) {}
      VPC = null; VP = null; VP_ETAT = '';
      const L = [LIGNE('FR0000000001', 'Fonds Actif Un', 'Actions'), LIGNE('FR0000000002', 'Fonds Retiré', 'Actions', { retire_le: '2026-11-20', donnees_au: '2026-10-01', sfdr: 9, date_fin_entrees: '2026-12-31' }),
        LIGNE('FR0000000003', 'Fonds Actif Deux', 'Obligataire', { donnees_au: '2026-11-27' })];
      const appels = [];
      // l'API rend au plus 1 000 lignes par requête : la page lit par plages
      const GROS = Array.from({ length: 1002 }, (_, i) => LIGNE('XX' + String(i).padStart(10, '0'), 'Fonds ' + i, 'Actions', { contrat: 'PERtinence Retraite' }));
      SB = { from: (tb) => ({ select: () => ({ order: () => ({ range: async (a, b) => { appels.push([tb, a, b]); return { data: (tb === 'supports_vieplus' ? L : tb === 'supports_pertinence' ? GROS : []).slice(a, b + 1), error: null }; } }) }) }) };
      SBUSER = { id: 'test' }; EST_ADMIN = false; PARCOURS = { statut: 'ROLE_ADMAN' };
      showTab('res'); curTab = 'res'; showResSub('plus');
      await vpLoad();
      const noms = () => [...document.querySelectorAll('#vpBody tr td b')].map(x => x.textContent);
      const defaut = { noms: noms(), compte: document.getElementById('vpCount').textContent, filtre: document.getElementById('vpRetLbl').hidden, intro: document.getElementById('vpIntro').textContent, src: document.getElementById('vpSrc').textContent };
      const c = document.getElementById('vpRet'); c.checked = true; c.dispatchEvent(new Event('change', { bubbles: true }));
      const tr = document.querySelectorAll('#vpBody tr')[2];
      const avec = { noms: noms(), compte: document.getElementById('vpCount').textContent, classe: tr.className, texte: tr.textContent };
      document.querySelector('.vp-tbl th[data-vpt="nom"]').click(); document.querySelector('.vp-tbl th[data-vpt="nom"]').click();
      const trie = noms();
      document.querySelector('#resPlusSub button[data-rp="per"]').click();
      await vpLoad();
      const per = { compte: document.getElementById('vpCount').textContent, filtre: document.getElementById('vpRetLbl').hidden, coche: document.getElementById('vpRet').checked };
      return { defaut, avec, trie, per, appels };
    }, LIGNE.toString());
    expect(erreurs).toEqual([]);
    expect(r.defaut.noms).toEqual(['Fonds Actif Un', 'Fonds Actif Deux']);
    expect(r.defaut.compte).toBe('2 supports sur 2');
    expect(r.defaut.filtre).toBe(false);
    expect(r.defaut.intro).toContain('les 2 supports du catalogue');
    expect(r.defaut.intro).toContain('1 support ne figure plus dans le dernier export');
    expect(r.defaut.src).toContain('27/11/2026');                    // date du dernier import, pas celle d'un support retiré
    expect(r.avec.noms).toEqual(['Fonds Actif Un', 'Fonds Actif Deux', 'Fonds Retiré']);
    expect(r.avec.compte).toBe('3 supports sur 3 (dont 1 retiré)');
    expect(r.avec.classe).toBe('vp-ret');                            // gris, sans surlignage article 9
    expect(r.avec.texte).toContain('Retiré du contrat le 20/11/2026');
    expect(r.avec.texte).not.toContain('Entrées jusqu’au');
    expect(r.trie).toEqual(['Fonds Actif Un', 'Fonds Actif Deux', 'Fonds Retiré']);   // un tri laisse les retirés en bas
    expect(r.per.compte).toBe('1002 supports sur 1002');             // au-delà de 1 000 lignes, une deuxième plage est lue
    expect(r.per.filtre).toBe(true);
    expect(r.per.coche).toBe(false);
    expect(r.appels).toEqual([['supports_vieplus', 0, 999], ['supports_pertinence', 0, 999], ['supports_pertinence', 1000, 1999]]);
  });

  // Fabrique dans la page un export .xls au format de l'assureur (noms et ISIN fictifs)
  const FABRIQUE = `(async (contrat, lignes) => {
    const X = await siMoteur();
    const C = Object.values(SI_COLS).concat(SI_LAB.map(l => l[0]), SI_ANNEES.map(y => 'Performances annuelles ' + y), ['Dernière VL 2025', 'Dernière VL 2026', 'Date dernière VL 2026']);
    const rangs = [[contrat], C].concat(lignes.map(l => C.map(c => {
      if (c === 'Code Isin') return l.isin; if (c === 'Unité de compte') return l.nom; if (c === 'Gestionnaire') return 'SGP';
      if (c === 'Catégorie MorningStar') return l.cat === undefined ? 'Actions International Gdes Cap. Mixte' : l.cat;
      if (c === 'Notation MorningStar') return '3'; if (c === 'Indice de risque') return String(l.sri || 4); if (c === 'Classification SFDR') return 'Article 8';
      if (c === 'Frais de gestion') return '1,6%'; if (c === 'ISR') return l.isr ? 'O' : 'N'; if (c === 'Date de fin des entrées' || c === 'Date de fermeture commerciale') return 2958465;
      if (c === 'Date dernière VL 2026') return 46350; if (/^Date/.test(c)) return 39027; if (/^Performances|^Volatilit/.test(c)) return 0.1234; if (/VL|Actifs/.test(c)) return 100.5;
      if (/^Eligibilit|^PAI$/.test(c)) return 'N'; if (c === 'Préavis' || /AMF/.test(c)) return '0'; if (/^Devise/.test(c)) return 'EUR'; if (/^Périodicité/.test(c)) return 'Journalière';
      if (/SFDR|Taxonomie|Sharpe/.test(c)) return 0.5; return 'N'; })));
    const wb = X.utils.book_new(); X.utils.book_append_sheet(wb, X.utils.aoa_to_sheet(rangs), 'Catalogue');
    return new File([X.write(wb, { type: 'array', bookType: 'biff8' })], contrat + '.xls');
  })`;

  test('Admin → Contenu → Supports : dépôt de l’export, contrôles, aperçu, classement des nouveaux, import, historique et restauration', async ({ page }) => {
    const erreurs = await ouvrir(page);
    const r = await page.evaluate(async ([LIGNE_SRC, FABRIQUE]) => {
      const LIGNE = new Function('return ' + LIGNE_SRC)(), fabriquer = eval(FABRIQUE);
      document.getElementById('lock').style.display = 'none'; document.getElementById('app').style.display = 'grid'; window.__booted = true;
      const isin = i => 'ZZ' + String(i).padStart(10, '0');
      // en base : 58 supports en cours (n° 1 à 58), 1 en cours absent du prochain fichier (n° 900), 1 retiré qui revient (n° 59)
      let BASE = Array.from({ length: 58 }, (_, i) => LIGNE(isin(i + 1), 'Fonds ' + (i + 1), 'Actions'));
      BASE.push(LIGNE(isin(900), 'Fonds Disparu', 'Actions'), LIGNE(isin(59), 'Fonds 59', 'Obligataire', { retire_le: '2026-10-01', zone: 'Europe', theme: 'Obligataire' }));
      let HIST = [{ id: 2, contrat: 'ca', type: 'import', fait_le: '2026-11-26T10:00:00Z', par: 'Admin Test', donnees_au: '2026-11-26', nb: 59, ajoutes: 2, retires: 1, modifies: 3, reactives: 0, note: null },
        { id: 1, contrat: 'ca', type: 'initial', fait_le: '2026-11-20T10:00:00Z', par: 'Claude', donnees_au: '2026-11-20', nb: 58, note: 'Chargement initial' }];
      const rpc = [], lus = [];
      const liste = (tb) => tb === 'supports_vieplus' ? BASE : [];
      SB = { from: (tb) => ({ select: (cols) => { lus.push([tb, cols]); return {
          order: (c) => tb === 'supports_imports' ? Promise.resolve({ data: HIST, error: null }) : ({ range: async (a, b) => ({ data: liste(tb).slice(a, b + 1), error: null }) }) }; } }),
        rpc: async (nom, args) => { if (!nom.startsWith('supports_')) return { data: null, error: null }; rpc.push([nom, args]); if (window.__rpcErr) return { data: null, error: { message: 'réservé aux administrateurs' } };
          return { data: nom === 'supports_importer' ? { id: 3, nb: args.p_lignes.length, ajoutes: 1, retires: 1, reactives: 1, modifies: args.p_modifies } : { id: 4, nb: 58 }, error: null }; } };
      SBUSER = { id: 'test' }; EST_ADMIN = true; EST_PROPRIO = false; MOI_ID = null;
      CONTENU = Object.assign({}, CONTENU || {}, { allocations_reco: { n: 'Prénom Nom', p: 'Prénom', r: [], liste: { date: '26/11/2026', g: [{ k: 'VI', t: 'Versement initial', isins: [isin(900)] }], note: {}, desc: {} } } });
      VP_CACHE.ca = { contrat: 'x', maj: '', source: '', l: [] }; VP = VP_CACHE.ca; VP_ETAT = 'ok';
      document.querySelectorAll('nav.tabs [data-v="admin"]').forEach(x => x.hidden = false);
      showTab('admin'); curTab = 'admin'; showAdminSub('cnt'); showCntSub('sup');
      const attendre = async (f) => { for (let i = 0; i < 200 && !f(); i++) await new Promise(r => setTimeout(r, 25)); };
      await attendre(() => SI.ok);
      const cartes = [...document.querySelectorAll('#siCartes .si-carte')];
      const onglets = [...document.querySelectorAll('#cntSub button')].map(b => b.dataset.cs);
      const carte = { n: cartes.length, titres: cartes.map(c => c.querySelector('h3').textContent), etat: cartes[0].querySelector('.si-etat').textContent,
        tuto: cartes[0].querySelector('.si-tuto').textContent, liens: cartes.map(c => c.querySelector('.si-tuto a').href), hist: cartes[0].querySelectorAll('.si-hist tbody tr').length,
        histPer: cartes[1].querySelectorAll('.si-hist').length, lien: hashFor('admin') };
      // 1. mauvais contrat, puis fichier tronqué : rien n'est proposé
      const fichier = (n, plus) => Array.from({ length: n }, (_, i) => ({ isin: isin(i + 1), nom: 'Fonds ' + (i + 1) })).concat(plus || []);
      await siFichier('ca', await fabriquer('Pertinence Retraite', fichier(59)));
      const mauvais = { msg: document.querySelector('#siCartes .si-msg').textContent, ap: !!document.getElementById('siAp') };
      await siFichier('ca', await fabriquer('Cristalliance Avenir', fichier(20)));
      const court = document.querySelector('#siCartes .si-msg').textContent;
      await siFichier('ca', new File(['pas un classeur'], 'x.xls'));
      const illisible = document.querySelector('#siCartes .si-msg').textContent;
      // 2. bon fichier : 59 connus (dont 1 retiré qui revient, 1 dont le SRI change) + 1 nouveau ; le n° 900 n'y est plus
      const L = fichier(59, [{ isin: isin(77), nom: 'Nouveau Fonds Santé Europe', cat: 'Actions Secteur Santé' }]); L[2].sri = 6; L[4].isr = true;
      await siFichier('ca', await fabriquer('Cristalliance Avenir', L));
      const ap = document.getElementById('siAp');
      const apercu = { puces: [...ap.querySelectorAll('.si-puce')].map(x => x.textContent), alertes: [...ap.querySelectorAll('.si-alerte')].map(x => x.textContent),
        nouveaux: [...ap.querySelectorAll('tr[data-si-n]')].map(t => [t.dataset.siN, t.querySelector('[data-si-c="famille"]').value, t.querySelector('[data-si-c="zone"]').value, t.querySelector('[data-si-c="theme"]').value]),
        blocs: [...ap.querySelectorAll('.si-bloc summary')].map(x => x.textContent), modif: ap.textContent.includes('SRI 4 → 6'), date: document.getElementById('siDate').value, rpcAvant: rpc.length,
        bouton: ap.querySelector('[data-si-a="importer"]').textContent };
      // 3. correction du classement du nouveau support, date, puis import
      const z = ap.querySelector('tr[data-si-n] [data-si-c="zone"]'); z.value = ' Europe '; z.dispatchEvent(new Event('change', { bubbles: true }));
      const th = ap.querySelector('tr[data-si-n] [data-si-c="theme"]'); th.value = ''; th.dispatchEvent(new Event('change', { bubbles: true }));
      const vide = th.value;
      const fa = ap.querySelector('tr[data-si-n] [data-si-c="famille"]'); fa.value = 'Diversifié / flexible'; fa.dispatchEvent(new Event('change', { bubbles: true }));
      document.getElementById('siDate').value = '2026-11-25';
      window.__rpcErr = true; document.querySelector('#siAp [data-si-a="importer"]').click(); await attendre(() => !SI.envoi && SI.msg);
      const refus = { msg: document.querySelector('#siCartes .si-msg').textContent, ap: !!document.getElementById('siAp'), date: document.getElementById('siDate').value };
      window.__rpcErr = false; document.querySelector('#siAp [data-si-a="importer"]').click(); await attendre(() => !SI.envoi && !SI.ap);
      const a = rpc[rpc.length - 1][1], nv = a.p_lignes.find(x => x.isin === isin(77)), un = a.p_lignes[0];
      const importe = { nom: rpc[rpc.length - 1][0], contrat: a.p_contrat, n: a.p_lignes.length, date: a.p_donnees_au, modifies: a.p_modifies, nv: [nv.famille, nv.famille_ordre, nv.zone, nv.theme, nv.categorie],
        un: [un.famille, un.zone, un.theme, un.sri, un.sfdr, un.frais_gestion, un.perf_1an, un.vl, un.vl_date, un.date_creation, un.date_fin_entrees, un.pea, un.labels, a.p_lignes[4].labels, a.p_lignes[2].sri],
        cles: Object.keys(un).length, msg: document.querySelector('#siCartes .si-msg').textContent, ap: !!document.getElementById('siAp'), cache: VP_CACHE.ca === undefined && VP === null };
      // 4. historique : la version en ligne ne se restaure pas ; l'autre demande une confirmation
      await attendre(() => SI.ok);
      const boutons = () => [...document.querySelectorAll('#siCartes .si-hist [data-si-r]')];
      const hist = { cour: document.querySelector('#siCartes .si-hist .si-cour').textContent, lignes: [...document.querySelectorAll('#siCartes .si-hist tbody tr')].map(t => t.textContent), n: boutons().length };
      const avantRest = rpc.length; boutons()[0].click();
      const conf = { rpc: rpc.length - avantRest, texte: boutons()[0].textContent };
      boutons()[0].click(); await attendre(() => !SI.envoi && SI.msg);
      const rest = { appel: rpc[rpc.length - 1], msg: document.querySelector('#siCartes .si-msg').textContent };
      return { onglets, carte, mauvais, court, illisible, apercu, vide, refus, importe, hist, conf, rest, cols: lus.find(x => x[0] === 'supports_imports')[1] };
    }, [LIGNE.toString(), FABRIQUE]);
    expect(erreurs).toEqual([]);
    expect(r.onglets).toEqual(['sug', 'sup']);                        // tous les admins ; « Édition » reste au propriétaire
    expect(r.carte.n).toBe(2);
    expect(r.carte.titres).toEqual(['Cristalliance Avenir', 'PERtinence Retraite']);
    expect(r.carte.etat).toContain('59 supports au catalogue · 1 retiré · données au 26/11/2026');
    expect(r.carte.tuto).toContain('Télécharger la liste de tous les supports (.xls)');
    expect(r.carte.liens).toEqual(['https://placement.stellium.fr/t3/cristalliance-avenir?onglet=gestion-financiere', 'https://placement.stellium.fr/t3/pertinence-retraite?onglet=gestion-financiere']);
    expect(r.carte.hist).toBe(2);
    expect(r.carte.histPer).toBe(0);
    expect(r.carte.lien).toBe('#admin?s=contenu&c=supports');
    expect(r.cols).not.toContain('instantane');                       // l'historique se liste sans les copies du catalogue
    expect(r.mauvais.msg).toContain('Ce fichier est l’export de PERtinence Retraite');
    expect(r.mauvais.ap).toBe(false);
    expect(r.court).toContain('ne contient que 20 supports');
    expect(r.illisible).toMatch(/introuvable|lisible/);
    expect(r.apercu.puces).toEqual(['60 supports dans le fichier', '+1 ajouté', '1 retiré', '2 modifiés', '1 de retour au catalogue']);
    expect(r.apercu.alertes).toHaveLength(1);
    expect(r.apercu.alertes[0]).toContain('1 support recommandé n’est plus dans le fichier : Fonds Disparu');
    expect(r.apercu.nouveaux).toEqual([['ZZ0000000077', 'Actions', 'Monde', 'Santé']]);    // règles de secours (la zone vient de la catégorie) + mots du nom
    expect(r.apercu.blocs).toEqual(['Nouveaux supports à classer (1)', 'Supports absents du fichier (1)', 'Supports de retour au catalogue (1)', 'Supports modifiés (2)']);
    expect(r.apercu.modif).toBe(true);
    expect(r.apercu.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(r.apercu.rpcAvant).toBe(0);                                // rien n'est écrit avant la validation
    expect(r.apercu.bouton).toBe('Importer les 60 supports');
    expect(r.vide).toBe('Santé');                                     // un classement vide est refusé
    expect(r.refus.msg).toContain('L’import a échoué, rien n’a été modifié : réservé aux administrateurs');
    expect(r.refus.ap).toBe(true);                                    // l'aperçu reste, avec la date saisie
    expect(r.refus.date).toBe('2026-11-25');
    expect(r.importe.nom).toBe('supports_importer');
    expect(r.importe.contrat).toBe('ca');
    expect(r.importe.n).toBe(60);
    expect(r.importe.date).toBe('2026-11-25');
    expect(r.importe.modifies).toBe(2);                              // SRI du n° 3, label du n° 5
    expect(r.importe.nv).toEqual(['Diversifié / flexible', 4, 'Europe', 'Santé', 'Actions Secteur Santé']);
    expect(r.importe.un).toEqual(['Actions', 'Monde', 'Cœur de portefeuille', 4, 8, 1.6, 12.34, 100.5, '2026-11-24', '2006-11-06', null, false, null, 'Label ISR', 6]);
    expect(r.importe.cles).toBe(61);                                  // toutes les colonnes de la table, hors contrat / date / source posés par le serveur
    expect(r.importe.msg).toContain('Import terminé : 60 supports au catalogue, 1 ajouté, 1 retiré, 2 modifiés, 1 de retour');
    expect(r.importe.ap).toBe(false);
    expect(r.importe.cache).toBe(true);                               // la page des supports relira le catalogue
    expect(r.hist.cour).toBe('En ligne');
    expect(r.hist.lignes[0]).toContain('Import · +2 ajoutés, 1 retiré, 3 modifiés');
    expect(r.hist.lignes[1]).toContain('Chargement initial');
    expect(r.hist.n).toBe(1);
    expect(r.conf).toEqual({ rpc: 0, texte: 'Confirmer la restauration' });
    expect(r.rest.appel[0]).toBe('supports_restaurer');
    expect(r.rest.appel[1].p_id).toBe(1);
    expect(r.rest.msg).toContain('restaurée (58 supports)');
  });

  test('le lecteur Excel n’est chargé que dans l’onglet Supports et la page ne contient aucune donnée de catalogue', () => {
    const idx = lire('index.html');
    expect(idx).not.toMatch(/<script[^>]+xlsx\.js/);                 // chargé à la demande par siMoteur()
    expect(idx).toContain("s.src = 'xlsx.js?v='+SI_VERSION");
    expect(fs.existsSync(path.join(RACINE, 'xlsx.js'))).toBe(true);
    expect(lire('publier.cmd')).toContain('editeur.js xlsx.js update.py');
    expect(idx).not.toContain('espaceclient.suravenir.fr/web');      // pas de lien à jeton personnel dans la page
    expect(idx).not.toContain('token=');
  });
});

test.describe('Admin → Membres : demandes et désactivation (06/11/2026)', () => {
  test('Membres regroupe la liste et les demandes d’accès ; les adresses restent valables', async ({ page }) => {
    await ouvrir(page);
    const r = await page.evaluate(() => {
      document.getElementById('lock').style.display = 'none';
      document.getElementById('app').style.display = 'grid';
      window.__booted = true; EST_ADMIN = true;
      document.querySelectorAll('nav.tabs [data-v="admin"]').forEach(x => x.hidden = false);
      const haut = [...document.querySelectorAll('#adminSub button')].map(b => b.dataset.s);
      const dans = [...document.querySelectorAll('#mbgSub button')].map(b => b.dataset.s);
      showTab('admin'); curTab = 'admin'; showAdminSub('dem');
      const dem = { grp: document.getElementById('sv-mbg').classList.contains('on'), dem: document.getElementById('sv-dem').classList.contains('on'),
        liste: document.getElementById('sv-mbr').classList.contains('on'), bouton: document.querySelector('#adminSub button.on').dataset.s, lien: hashFor('admin') };
      showAdminSub('frm');
      const ailleurs = document.getElementById('sv-mbg').classList.contains('on');
      showAdminSub('mbg'); const retour = curSub;
      showAdminSub('mbr'); const liste = hashFor('admin');
      majBadgeDem(3);
      const pastille = document.getElementById('demBadgeTop').textContent;
      return { haut, dans, dem, ailleurs, retour, liste, pastille, slug: SLUG_ADMIN['demandes'] };
    });
    expect(r.haut).toContain('mbg');
    expect(r.haut).not.toContain('dem');
    expect(r.haut).not.toContain('mbr');
    expect(r.dans).toEqual(['mbr', 'dem']);
    expect(r.dem).toEqual({ grp: true, dem: true, liste: false, bouton: 'mbg', lien: '#admin?s=demandes' });
    expect(r.ailleurs).toBe(false);
    expect(r.retour).toBe('dem');
    expect(r.liste).toBe('#admin');
    expect(r.pastille).toBe('3');
    expect(r.slug).toBe('dem');
  });

  test('désactiver / réactiver un compte depuis la liste des membres', async ({ page }) => {
    const erreurs = await ouvrir(page);
    const r = await page.evaluate(async () => {
      document.getElementById('lock').style.display = 'none';
      document.getElementById('app').style.display = 'grid';
      window.__booted = true;
      SBUSER = { id: 'u1', email: 'a@test.invalid' };
      const il = h => new Date(Date.now() - h * 3600000).toISOString();
      let rows = [
        { email: 'a@test.invalid', nom: 'Alice', derniere: il(5), creation: il(500), est_admin: true, proprietaire: true },
        { email: 'c@test.invalid', nom: 'Chef', derniere: il(5), creation: il(500), est_admin: true, modifiable: true },
        { email: 'b@test.invalid', nom: 'Bruno', derniere: il(5), creation: il(500), est_admin: false, modifiable: true },
      ];
      const appels = [], confirmations = [], rpcs = [];
      SB = { rpc: async (nom, args) => { rpcs.push(nom);
               if (nom === 'est_admin') return { data: true, error: null };
               if (nom === 'membres_connectes') return { data: rows, error: null };
               if (nom === 'definir_actif') { appels.push(args);
                 rows = rows.map(m => m.email === args.p_email ? Object.assign({}, m, { desactive_le: args.p_actif ? null : '2026-11-06T09:00:00Z', desactive_par: args.p_actif ? null : 'a@test.invalid' }) : m);
                 return { data: { ok: true }, error: null }; }
               return { data: null, error: null }; },
             from: () => ({ select() { return this; }, order() { return this; }, eq() { return this; },
                            in() { return this; }, gte() { return this; }, limit() { return this; },
                            then(r) { return Promise.resolve({ data: [], error: null }).then(r); } }) };
      window.confirm = (t) => { confirmations.push(t); return true; };
      await buildMembres();
      const cell = i => document.querySelectorAll('#mbrBody tr')[i].lastElementChild.textContent;
      const avant = [cell(0), cell(1), cell(2)];
      document.querySelector('#mbrBody tr:nth-child(3) .act-b').click();
      await new Promise(f => setTimeout(f, 50));
      const apres = { cell: cell(2), off: document.querySelector('#mbrBody tr:nth-child(3)').classList.contains('mbr-off'),
                      note: document.getElementById('mbrNote').textContent, msg: document.getElementById('mbrMsg').textContent };
      document.querySelector('#mbrBody tr:nth-child(3) .act-b').click();
      await new Promise(f => setTimeout(f, 50));
      return { avant, apres, appels, fin: cell(2), confirmations, admin: rpcs.filter(n => n === 'definir_admin').length };
    });
    expect(r.avant[0]).toContain('ton propre compte');
    expect(r.avant[1]).toContain('retire d’abord l’accès admin');
    expect(r.avant[2]).toContain('Désactiver le compte');
    expect(r.apres.cell).toContain('Désactivé');
    expect(r.apres.cell).toContain('depuis le 06/11/2026 par a');
    expect(r.apres.cell).toContain('Réactiver le compte');
    expect(r.apres.off).toBe(true);
    expect(r.apres.note).toContain('1 compte désactivé');
    expect(r.apres.msg).toContain('est désactivé');
    expect(r.appels).toEqual([{ p_email: 'b@test.invalid', p_actif: false }, { p_email: 'b@test.invalid', p_actif: true }]);
    expect(r.fin).toContain('Désactiver le compte');
    // une seule confirmation par clic, jamais celle du rôle administrateur (bug du 06/11/2026)
    expect(r.confirmations.length).toBe(2);
    expect(r.confirmations.join(' ')).not.toContain('administrateur');
    expect(r.admin).toBe(0);
    expect(erreurs).toEqual([]);
  });

  test('un compte désactivé voit « Compte désactivé » à la connexion', async ({ page }) => {
    await ouvrir(page);
    const r = await page.evaluate(async () => {
      const lire = async (acces) => {
        initSync = async () => true; silentUnlock = async () => false; oauthOuvrir = () => {};
        SBUSER = { id: 'u9', email: 'zoe@test.invalid' };
        SB = { rpc: async (nom) => nom === 'mon_acces' ? { data: acces, error: null } : { data: null, error: null }, auth: {} };
        document.getElementById('lockErr').innerHTML = '';
        await demarrer();
        return document.getElementById('lockErr').textContent;
      };
      return { off: await lire({ autorise: false, desactive_le: '2026-11-06T09:00:00Z' }),
               attente: await lire({ autorise: false, desactive_le: null }) };
    });
    expect(r.off).toContain('Compte désactivé');
    expect(r.off).toContain('zoe@test.invalid');
    expect(r.off).toContain('06/11/2026');
    expect(r.off).toContain('Utiliser un autre compte');
    expect(r.attente).toContain('Accès en attente de validation');
  });
});


test.describe('Admin → Logs Kairos (06/11/2026)', () => {
  test('Logs Kairos regroupe Journal et Changelog ; les adresses restent valables', async ({ page }) => {
    const erreurs = await ouvrir(page);
    const r = await page.evaluate(() => {
      document.getElementById('lock').style.display = 'none';
      document.getElementById('app').style.display = 'grid';
      window.__booted = true; EST_ADMIN = true;
      document.querySelectorAll('nav.tabs [data-v="admin"]').forEach(x => x.hidden = false);
      const haut = [...document.querySelectorAll('#adminSub button')].map(b => b.dataset.s);
      const libelle = document.querySelector('#adminSub button[data-s="logs"]').textContent.trim();
      const dans = [...document.querySelectorAll('#logsSub button')].map(b => b.dataset.s);
      showTab('admin'); curTab = 'admin'; showAdminSub('log');
      const log = { grp: document.getElementById('sv-logs').classList.contains('on'), log: document.getElementById('sv-log').classList.contains('on'),
        jrn: document.getElementById('sv-jrn').classList.contains('on'), bouton: document.querySelector('#adminSub button.on').dataset.s, lien: hashFor('admin'),
        liste: document.querySelectorAll('#clListe .cl-j').length };
      showAdminSub('mbr');
      const ailleurs = document.getElementById('sv-logs').classList.contains('on');
      showAdminSub('logs'); const retour = curSub;
      showAdminSub('jrn'); const lienJ = hashFor('admin');
      majBadgeJrn(2);
      return { haut, libelle, dans, log, ailleurs, retour, lienJ, pastille: document.getElementById('jrnBadgeTop').textContent,
               slugs: [SLUG_ADMIN['journal'], SLUG_ADMIN['changelog'], SLUG_ADMIN['logs-kairos']] };
    });
    expect(r.haut).toContain('logs');
    expect(r.haut).not.toContain('jrn');
    expect(r.haut).not.toContain('log');
    expect(r.libelle).toBe('Logs Kairos');
    expect(r.dans).toEqual(['jrn', 'log']);
    expect(r.log).toMatchObject({ grp: true, log: true, jrn: false, bouton: 'logs', lien: '#admin?s=changelog' });
    expect(r.log.liste).toBeGreaterThan(0);
    expect(r.ailleurs).toBe(false);
    expect(r.retour).toBe('log');
    expect(r.lienJ).toBe('#admin?s=journal');
    expect(r.pastille).toBe('2');
    expect(r.slugs).toEqual(['jrn', 'log', 'logs']);
    expect(erreurs).toEqual([]);
  });
});

/* ------------------------------------------------------------------ */
test.describe('Sommaire et liens de section des fiches (17/11/2026)', () => {
  const contenu = () => {
    CONTENU = Object.assign(CONTENU || {}, {
      pages: {
        'longue': { t: 'Fiche longue', i: '🧾', n: 1, h: '<p>Intro.</p>'
          + '<h2 id="s-qui-est-concerne">Qui est concerné ?</h2>' + '<p>x</p>'.repeat(30)
          + '<h2>Démarches &amp; délais</h2>' + '<p>y</p>'.repeat(30)
          + '<details class="h2"><summary>Bloc</summary><div class="dbody"><h2>Cœur caché</h2><p>z</p></div></details>'
          + '<h2 id="acc">Démarches &amp; délais</h2>' + '<p>w</p>'.repeat(30) },
        'courte': { t: 'Fiche courte', i: '🧾', n: 2, h: '<h2>Un</h2><p>a</p><h2>Deux</h2><p>b</p>' },
      },
      fiches: [{ t: 'Outils', i: '🛠️', pages: ['longue', 'courte'] }],
    });
  };
  test('ids figés, sommaire, lien direct vers une section repliée, icône de copie', async ({ page }) => {
    await page.setViewportSize({ width: 1300, height: 900 });
    const erreurs = await ouvrir(page);
    const r = await page.evaluate((f) => {
      eval('(' + f + ')')(); localStorage.removeItem('kairos_ps'); PS_PREF.som = false;
      showPage('longue');
      const c = document.getElementById('psheetCard');
      return { ids: [...c.querySelectorAll('.nc h2')].map(h => h.id), som: [...c.querySelectorAll('.ps-som li a')].map(a => a.getAttribute('href')),
        n: c.querySelector('.ps-som-n').textContent, liens: c.querySelectorAll('.nc h2 .h-lien').length,
        acc: document.getElementById('acc') && document.getElementById('acc').tagName };
    }, contenu.toString());
    // l'id existant est gardé, les autres sont calculés depuis le titre (sans accents), dédoublonnés, préfixés « s- »
    expect(r.ids).toEqual(['s-qui-est-concerne', 's-demarches-delais', 's-coeur-cache', 's-demarches-delais-2']);
    expect(r.som).toEqual(['#p/longue/qui-est-concerne', '#p/longue/demarches-delais', '#p/longue/coeur-cache', '#p/longue/demarches-delais-2']);
    expect(r.n).toContain('4 sections');
    expect(r.liens).toBe(4);
    expect(r.acc).toBe('DIV');           // un titre ne vole jamais l'id d'un élément du portail
    // clic dans le sommaire : on défile jusqu'à la section, l'adresse suit, la fiche n'est pas redessinée
    await page.evaluate(() => { document.querySelector('#psheetCard .ps-body').dataset.t = '1'; });
    await page.click('#psheet .ps-som a[href="#p/longue/coeur-cache"]');
    await page.waitForTimeout(700);
    const s = await page.evaluate(() => {
      const b = document.querySelector('#psheetCard .ps-body'), h = document.getElementById('s-coeur-cache');
      return { hash: location.hash, meme: b.dataset.t === '1', ouvert: h.closest('details').open,
        visible: h.getBoundingClientRect().top - b.getBoundingClientRect().top };
    });
    expect(s.hash).toBe('#p/longue/coeur-cache');
    expect(s.meme).toBe(true);
    expect(s.ouvert).toBe(true);
    expect(s.visible).toBeLessThan(60);
    // sommaire replié : retenu sur l'appareil
    await page.click('#psheet .ps-som-t');
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem('kairos_ps')).som)).toBe(true);
    // icône lien : copie l'adresse complète de la section
    await page.evaluate(() => { window.__copie = null; copierTexte = t => { window.__copie = t; return Promise.resolve(true); }; });
    await page.hover('#s-demarches-delais-2');
    await page.click('#s-demarches-delais-2 .h-lien');
    await page.waitForTimeout(100);
    const k = await page.evaluate(() => ({ copie: window.__copie, hash: location.hash, toast: (document.getElementById('lienToast') || {}).textContent }));
    expect(k.copie).toMatch(/#p\/longue\/demarches-delais-2$/);
    expect(k.hash).toBe('#p/longue/demarches-delais-2');
    expect(k.toast).toContain('copié');
    expect(erreurs).toEqual([]);
  });
  test('lien partagé vers une section : la fiche s’ouvre à la section ; section inconnue : en haut ; pas de sommaire sous 3 titres', async ({ page }) => {
    await page.setViewportSize({ width: 1300, height: 900 });
    const erreurs = await ouvrir(page);
    const r = await page.evaluate(async (f) => {
      eval('(' + f + ')')(); localStorage.removeItem('kairos_ps');
      const b = document.querySelector('nav.tabs [data-v="fiches"]'); if (b) b.hidden = false;
      history.replaceState(null, '', '#p/longue/demarches-delais-2'); HASH_INITIAL = location.hash; PS_FOND_FAIT = false;
      routeHash();
      await new Promise(ok => setTimeout(ok, 300));
      const body = document.querySelector('#psheetCard .ps-body'), h = document.getElementById('s-demarches-delais-2');
      const a = { ouvert: document.getElementById('psheet').classList.contains('on'), tab: curTab, ecart: Math.round(h.getBoundingClientRect().top - body.getBoundingClientRect().top), defile: body.scrollTop > 0 };
      closePage();
      history.replaceState(null, '', '#p/longue/titre-renomme'); routeHash();
      await new Promise(ok => setTimeout(ok, 200));
      const inconnu = { ouvert: document.getElementById('psheet').classList.contains('on'), haut: document.querySelector('#psheetCard .ps-body').scrollTop };
      closePage(); showPage('courte');
      const courte = { som: !!document.querySelector('#psheetCard .ps-som'), liens: document.querySelectorAll('#psheetCard .nc h2 .h-lien').length };
      return { a, inconnu, courte, figer: ancresFiger('<h2>Été 2026</h2><p>x</p><h2 id="s-garde">Autre</h2>'), intact: ancresFiger('<h2 id="s-a">A</h2>') };
    }, contenu.toString());
    expect(r.a).toMatchObject({ ouvert: true, tab: 'fiches', defile: true });
    expect(Math.abs(r.a.ecart)).toBeLessThan(30);
    expect(r.inconnu).toEqual({ ouvert: true, haut: 0 });
    expect(r.courte).toEqual({ som: false, liens: 2 });
    expect(r.figer).toBe('<h2 id="s-ete-2026">Été 2026</h2><p>x</p><h2 id="s-garde">Autre</h2>');
    expect(r.intact).toBe('<h2 id="s-a">A</h2>');
    expect(erreurs).toEqual([]);
  });
  test('régression du 17/11/2026 : lien de section ouvert avant le chargement des droits, puis redessiné en clair ; copie sans réponse du presse-papiers', async ({ page }) => {
    await page.setViewportSize({ width: 1300, height: 900 });
    const erreurs = await ouvrir(page);
    const r = await page.evaluate(async (f) => {
      eval('(' + f + ')')(); localStorage.removeItem('kairos_ps');
      const vrai = ficheAcces; ficheAcces = () => ({ ok: false, raison: 'S’ouvre quand ton parrain valide ta phase 1' });
      history.replaceState(null, '', '#p/longue/demarches-delais-2'); routeHash();
      const avant = !!document.querySelector('#psheetCard .ff-verrou');
      ficheAcces = vrai; routeHash();                       // les droits arrivent : routeHash repasse
      await new Promise(ok => setTimeout(ok, 300));
      const apres = { verrou: !!document.querySelector('#psheetCard .ff-verrou'), section: !!document.getElementById('s-demarches-delais-2') };
      // presse-papiers qui ne répond jamais : la copie passe quand même et le message s'affiche
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: () => new Promise(() => {}) } });
      document.querySelector('#s-qui-est-concerne .h-lien').click();
      await new Promise(ok => setTimeout(ok, 1800));
      const t = document.getElementById('lienToast');
      return { avant, apres, toast: t && t.textContent, on: !!t && t.classList.contains('on') };
    }, contenu.toString());
    expect(r.avant).toBe(true);
    expect(r.apres).toEqual({ verrou: false, section: true });
    expect(r.toast).toContain('🔗');
    expect(r.on).toBe(true);
    expect(erreurs).toEqual([]);
  });
});

/* ------------------------------------------------------------------ */
test.describe('Parcours : première formation réservée (26/11/2026)', () => {
  test('une inscription à une formation à venir valide la case ; les autres étapes attendent la séance', async ({ page }) => {
    const erreurs = await ouvrir(page);
    const r = await page.evaluate(() => {
      PARCOURS = { etapes: { formation_reservee: { d: null, f: '2026-12-10', src: 'formation' }, dm: { d: null, f: '2026-12-12', src: 'atelier' }, ad: { d: '2026-10-02', f: null } } };
      const e = miAction({ id: '1.1' }, { id: 'form1', v: 'auto', auto: 'formation_reservee' });
      const passee = (PARCOURS.etapes.formation_reservee = { d: '2026-11-02', f: '2026-12-10' }, faitAuto('formation_reservee'));
      PARCOURS.etapes.formation_reservee = { d: null, f: '2026-12-10' };
      return { resa: estValide(faitAuto('formation_reservee')), ok: e.ok, d: e.d, mention: autoMention('formation_reservee'), dm: estValide(faitAuto('dm')), dmMention: autoMention('dm'),
        ad: estValide(faitAuto('ad')), passee: [passee.d, !!passee.res], rien: (PARCOURS.etapes.formation_reservee = { d: null, f: null }, estValide(faitAuto('formation_reservee'))) };
    });
    expect(erreurs).toEqual([]);
    expect(r.resa).toBe(true);
    expect(r.ok).toBe(true);
    expect(r.d).toBe('');
    expect(r.mention).toContain('Réservée pour le');
    expect(r.dm).toBe(false);                            // une Découverte Métier à venir n'est pas validée
    expect(r.dmMention).toContain('validé après la séance');
    expect(r.ad).toBe(true);
    expect(r.passee).toEqual(['2026-11-02', false]);     // une formation déjà suivie garde sa date
    expect(r.rien).toBe(false);
  });
});

test.describe('Anniversaires de la lignée (17/11/2026)', () => {
  test('bandeau en haut de l’accueil, sous le message de bienvenue, le jour J seulement', async ({ page }) => {
    await page.setViewportSize({ width: 1300, height: 900 });
    const erreurs = await ouvrir(page);
    await poser(page, { atelier: ATELIER_SEMAINE_PASSEE });
    const r = await page.evaluate(() => {
      const md = n => { const d = new Date(TODAY); d.setDate(d.getDate() + n); return String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };
      const ajout = (id, name, n) => { const m = { id, name, nn: norm(name) }; M.push(m); byId.set(id, m); LIGNEE_IDS.add(id); ADH.add(id); EXTRA[id] = Object.assign(EXTRA[id] || {}, { bd: md(n) }); };
      ajout(70001, 'Alice Fete', 0); ajout(70002, 'Bruno Bientot', 1); ajout(70003, 'Chloe Tard', 3); ajout(70004, 'Denis Passe', -1); ajout(70005, 'Emma Fete', 0);
      buildHome();
      const bd = document.getElementById('homeBd');
      return { visible: !bd.hidden, apresBienvenue: bd.previousElementSibling && bd.previousElementSibling.id, dansLeBas: !!bd.closest('#homeMore'),
        noms: [...bd.querySelectorAll('.bd')].map(x => x.textContent), auj: [...bd.querySelectorAll('.bd.auj')].map(x => x.textContent) };
    });
    expect(r.visible).toBe(true);
    expect(r.apresBienvenue).toBe('welcome');
    expect(r.dansLeBas).toBe(false);
    expect(r.noms.length).toBe(2);                      // demain, J-3 et la veille ne s'affichent pas (règle du 27/11/2026)
    expect(r.noms[0]).toContain('Alice Fete');
    expect(r.auj).toEqual(r.noms);
    expect(r.noms[1]).toContain('Emma Fete');
    expect(erreurs).toEqual([]);
  });
});

/* ------------------------------------------------------------------ */
test.describe('Fiches v2 (07/12/2026)', () => {
  // Contenu minimal : trois fiches actuelles (dont une réécrite au nouveau gabarit, une fusion de deux) et une non rangée
  const contenu = () => {
    CONTENU = Object.assign(CONTENU || {}, {
      pages: {
        'r1': { t: 'R1 - Trame', n: 1, h: '<div class="callout c-blue_bg"><span class="ico">🎯</span><div><p><b>En bref :</b> le R1 actuel.</p></div></div>'
          + '<h2 id="s-1-avant">1. Avant</h2><p>Premiers R1 accompagnés.</p><details class="h3"><summary>Étape 1 : agenda</summary><div class="dbody"><p>Invitation agenda détaillée.</p></div></details>'
          + '<div class="tpl"><button class="copy" type="button">Copier</button><pre>Bonjour [Prénom], je te confirme</pre></div>'
          + '<h2 id="s-2-apres">2. Après</h2><p><b>Le SMS :</b></p><div class="tpl"><button class="copy" type="button">Copier</button><pre>Petit rappel pour demain</pre></div>' },
        'prise-r0': { t: 'Prise de R0', n: 2, h: '<div class="callout c-blue_bg"><span class="ico">🎯</span><div><p><b>En bref :</b> appeler en direct.</p></div></div><h2 id="s-a">1. Le déroulé</h2><p>Un appel chaleureux, mot magique zanzibar.</p><h2 id="s-b">2. Le vocal</h2><div class="tpl"><button class="copy" type="button">Copier</button><pre>Message vocal</pre></div>' },
        'r0-trame': { t: 'R0 - Trame', n: 3, h: '<h2 id="s-c">1. La trame</h2><p>Préparer le terrain.</p>' },
        'orpheline': { t: 'Fiche orpheline', n: 9, h: '<p>Personne ne l’a rangée.</p>' },
      },
      fiches_resumes: { 'r1': 'Résumé du R1' },
      fiches_v2: {
        defaut: 'rdv',
        situations: [
          { id: 'prospecte', t: 'Je prospecte', d: 'Décrocher un R1', items: [{ slugs: ['prise-r0', 'r0-trame', 'inexistante'], t: 'R0 : décrocher le R1', b: ['Débutant'] }] },
          { id: 'rdv', t: 'J’ai un rendez-vous', d: 'R1, R2', parcours: [{ t: 'R0', f: 'r0-trame' }, { t: 'R1', f: 'r1' }, { t: 'R9', f: 'absente' }], items: [{ slugs: ['r1'] }] },
        ],
        fiches: { 'r1': { t: 'R1 : la découverte', etape: 'Étape 2', bref: 'Le <b>nouveau</b> R1.', blocs: [
          { k: 'etapes', t: 'L’essentiel', cols: [{ t: 'Avant', items: ['a', 'b'] }, { t: 'Pendant', items: ['c'] }] },
          { k: 'modeles', t: 'Modèles à copier', items: [{ t: 'Confirmation', k: 'Mail', src: { n: 1 } }, { t: 'Écrit pour la v2', txt: 'Texte <v2>' }, { t: 'Cassé', src: { n: 9 } }] },
          { k: 'pieges', t: 'Pièges', items: ['<b>Piège</b> un'] },
          { k: 'plus', t: 'Cas particuliers', items: [{ t: 'Section', src: { h2: 's-1-avant' } }, { t: 'Repliable', src: { det: 'Étape 1 : agenda' } }, { t: 'Écrit', h: '<p>Libre</p>' }] },
          { k: 'choix', t: 'Statut', options: [{ l: 'CIF', blocs: [{ k: 'liste', ol: true, items: ['étape CIF'] }] }, { l: 'Agent', blocs: [{ k: 'liste', items: ['étape agent'] }] }] },
        ], sources: 'formation X' } },
      },
    });
  };
  const etat = () => ({
    tab: curTab, on: (document.querySelector('section.view.on') || {}).id,
    menu: [...document.querySelectorAll('nav.tabs [data-v="fnew"]')].map(b => b.hidden),
  });

  test('réservé au propriétaire : menu masqué, onglet refusé, adresse renvoyée à l’accueil', async ({ page }) => {
    const erreurs = await ouvrir(page);
    const r = await page.evaluate(async (f) => {
      eval('(' + f + ')')();
      document.getElementById('lock').style.display = 'none'; document.getElementById('app').style.display = 'grid';
      const avant = [...document.querySelectorAll('nav.tabs [data-v="fnew"]')].map(b => b.hidden);
      EST_PROPRIO = false; fv2Menu();
      curTab = showTab('fnew');
      const membre = { tab: curTab, on: document.querySelector('section.view.on').id, vide: document.getElementById('fv2Root').innerHTML };
      EST_PROPRIO = true; fv2Menu();
      curTab = showTab('fnew');
      const proprio = { tab: curTab, on: document.querySelector('section.view.on').id, menu: [...document.querySelectorAll('nav.tabs [data-v="fnew"]')].map(b => b.hidden) };
      return { avant, membre, proprio, slug: tabFromSlug('fiches-v2') };
    }, contenu.toString());
    expect(r.avant).toEqual([true]);
    expect(r.membre.tab).toBe('home');
    expect(r.membre.on).toBe('v-home');
    expect(r.membre.vide).toBe('');
    expect(r.proprio).toEqual({ tab: 'fnew', on: 'v-fnew', menu: [false] });
    expect(r.slug).toBe('fnew');
    expect(erreurs).toEqual([]);
  });

  test('accueil : situations, parcours, fusion, fiches non rangées, recherche dans le contenu', async ({ page }) => {
    const erreurs = await ouvrir(page);
    const r = await page.evaluate(async (f) => {
      eval('(' + f + ')')();
      EST_PROPRIO = true; window.__booted = true; FV2 = { vue:'fiches', s:'', q:'', f:'', o:0, c:0, m:'', mq:'' };
      curTab = showTab('fnew');
      const R = document.getElementById('fv2Root');
      const lire = () => ({ titre: R.querySelector('.fv2-liste-h h3').textContent, cartes: [...R.querySelectorAll('.fv2-card b, .fv2-r-t')].map(b => b.textContent),
        badges: [...R.querySelectorAll('.fv2-card')].map(c => [...c.querySelectorAll('.fv2-b')].map(b => b.textContent).join('+')) });
      const tuiles = [...R.querySelectorAll('.fv2-tile b')].map(b => b.textContent);
      const defaut = lire();
      const ruban = [...R.querySelectorAll('.fv2-ruban a, .fv2-ruban span:not(.t)')].map(a => a.tagName + ':' + a.textContent);
      R.querySelector('[data-fv2-s="prospecte"]').click();
      const pro = lire(); const h1 = location.hash;
      R.querySelector('[data-fv2-s="autres"]').click();
      const autres = lire();
      const q = document.getElementById('fv2Q'); q.focus(); q.value = 'zanzibar'; q.dispatchEvent(new Event('input', { bubbles: true }));
      await new Promise(r => setTimeout(r, 20));
      const cherche = lire(), focus = document.getElementById('fv2Q') === q && q.isConnected, h2 = location.hash;
      return { tuiles, defaut, ruban, pro, h1, autres, cherche, focus, h2 };
    }, contenu.toString());
    expect(r.tuiles).toEqual(['Je prospecte', 'J’ai un rendez-vous', 'Autres fiches']);
    expect(r.defaut.titre).toBe('J’ai un rendez-vous');                       // situation par défaut
    expect(r.defaut.cartes).toEqual(['R1 : la découverte']);
    expect(r.defaut.badges).toEqual(['Nouveau gabarit']);                     // fiche réécrite : badge automatique
    expect(r.ruban).toEqual(['A:R0', 'A:R1', 'SPAN:R9']);                      // une étape qui renvoie à une fiche d'une fusion mène à la fusion
    expect(r.pro.cartes).toEqual(['R0 : décrocher le R1']);
    expect(r.pro.badges).toEqual(['Débutant+Fusionnée']);                    // fusion : badge automatique, slug inconnu ignoré
    expect(r.h1).toBe('#fiches-v2?s=prospecte');
    expect(r.autres.cartes).toEqual(['Fiche orpheline']);
    expect(r.cherche.titre).toBe('Résultats pour « zanzibar »');
    expect(r.cherche.cartes).toEqual(['R0 : décrocher le R1']);              // trouvé dans le contenu, pas le titre
    expect(r.focus).toBe(true);                                               // la saisie ne redessine pas le champ
    expect(r.h2).toBe('#fiches-v2?s=autres&q=zanzibar');
    expect(erreurs).toEqual([]);
  });

  test('fiche réécrite : En bref, étapes numérotées à la suite, modèles et détails repris de la fiche actuelle, choix', async ({ page }) => {
    const erreurs = await ouvrir(page);
    const r = await page.evaluate(async (f) => {
      eval('(' + f + ')')();
      EST_PROPRIO = true; window.__booted = true; FV2 = { vue:'fiches', s:'', q:'', f:'', o:0, c:0, m:'', mq:'' };
      curTab = showTab('fnew');
      const R = document.getElementById('fv2Root');
      R.querySelector('.fv2-card[data-fv2-f="r1"]').click();
      const hash = location.hash;
      const mods = [...R.querySelectorAll('.fv2-acc')[0].querySelectorAll(':scope > details')].map(d => [d.querySelector('summary span').textContent, (d.querySelector('pre') || {}).textContent || d.querySelector('.fv2-manque').textContent]);
      const plus = [...R.querySelectorAll('.fv2-acc')[1].querySelectorAll(':scope > details')].map(d => d.querySelector('.nc').textContent.replace(/\s+/g, ' ').trim());
      const o = { h1: R.querySelector('h1').firstChild.textContent.trim(), bref: R.querySelector('.fv2-bref p').innerHTML, starts: [...R.querySelectorAll('.fv2-col ol')].map(x => x.getAttribute('start')),
        pieges: R.querySelector('.fv2-pieges').innerHTML, src: R.querySelector('.fv2-src').textContent, choix: R.querySelector('.fv2-choix ~ ol, section .fv2-ol').textContent,
        ferme: [...R.querySelectorAll('.fv2-acc > details')].every(d => !d.open), etape: R.querySelector('.fv2-etape').textContent };
      R.querySelector('[data-fv2-c="1"]').click();
      const choix2 = { txt: [...R.querySelectorAll('.fv2-ol')].map(x => x.textContent), hash: location.hash, on: R.querySelector('.fv2-choix .on').textContent };
      // la fiche actuelle s'ouvre par-dessus pour comparer
      R.querySelector('[data-fv2-old="r1"]').click();
      const ancienne = document.getElementById('psheet').classList.contains('on') && document.querySelector('#psheetCard h1').textContent.includes('R1 - Trame');
      closePage();
      // copier un modèle : le bouton commun des fiches
      const b = R.querySelector('.fv2-acc .tpl .copy');
      return { hash, mods, plus, o, choix2, ancienne, bouton: !!b };
    }, contenu.toString());
    expect(r.hash).toBe('#fiches-v2?f=r1');
    expect(r.o.h1).toBe('R1 : la découverte');
    expect(r.o.etape).toBe('Étape 2');
    expect(r.o.bref).toBe('Le <b>nouveau</b> R1.');
    expect(r.o.starts).toEqual(['1', '3']);                                   // la numérotation continue d'une colonne à l'autre
    expect(r.o.pieges).toContain('<b>Piège</b> un');
    expect(r.o.src).toBe('Sources : formation X');
    expect(r.o.ferme).toBe(true);
    expect(r.mods).toEqual([['Confirmation', 'Bonjour [Prénom], je te confirme'], ['Écrit pour la v2', 'Texte <v2>'], ['Cassé', 'Morceau introuvable dans la fiche actuelle.']]);
    expect(r.plus[0]).toContain('Premiers R1 accompagnés.');                  // section h2 reprise jusqu'au titre suivant…
    expect(r.plus[0]).toContain('Invitation agenda détaillée.');
    expect(r.plus[0]).not.toContain('Petit rappel');                          // … et pas au-delà
    expect(r.plus[1]).toBe('Invitation agenda détaillée.');                   // bloc repliable sans son titre
    expect(r.plus[2]).toBe('Libre');
    expect(r.o.choix).toContain('étape CIF');
    expect(r.choix2.on).toBe('Agent');
    expect(r.choix2.txt.join(' ')).toContain('étape agent');
    expect(r.choix2.txt.join(' ')).not.toContain('étape CIF');
    expect(r.choix2.hash).toBe('#fiches-v2?f=r1&c=1');
    expect(r.ancienne).toBe(true);
    expect(r.bouton).toBe(true);
    expect(erreurs).toEqual([]);
  });

  test('fiche pas encore réécrite : mise en forme automatique, fusion à la suite, renvoi #p/ gardé dans la v2', async ({ page }) => {
    const erreurs = await ouvrir(page);
    const r = await page.evaluate(async (f) => {
      eval('(' + f + ')')();
      EST_PROPRIO = true; window.__booted = true;
      CONTENU.pages['r0-trame'].h += '<p>Voir <a class="plink" href="#p/r1">le R1</a>.</p>';
      curTab = showTab('fnew');
      fv2ApplyState(new URLSearchParams('f=prise-r0'));
      const R = document.getElementById('fv2Root');
      const o = { h1: R.querySelector('h1').firstChild.textContent.trim(), auto: !!R.querySelector('.fv2-auto'), parties: [...R.querySelectorAll('.fv2-fus')].map(h => h.textContent),
        bref: R.querySelector('.fv2-bref').textContent, secs: [...R.querySelectorAll('.fv2-acc summary')].map(s => s.textContent),
        boutons: [...R.querySelectorAll('[data-fv2-old]')].map(b => b.textContent) };
      R.querySelector('a[href="#p/r1"]').click();
      o.apres = { h1: R.querySelector('h1').firstChild.textContent.trim(), panneau: document.getElementById('psheet').classList.contains('on'), hash: location.hash };
      return o;
    }, contenu.toString());
    expect(r.h1).toBe('R0 : décrocher le R1');
    expect(r.auto).toBe(true);
    expect(r.parties).toEqual(['Prise de R0', 'R0 - Trame']);
    expect(r.bref).toBe('En brefappeler en direct.');                        // « En bref : » retiré, une seule fois
    expect(r.secs).toEqual(['Le déroulé', 'Le vocal1 modèle', 'La trame']);  // numéros retirés, modèles comptés
    expect(r.boutons).toEqual(['Fiche actuelle : Prise de R0 ↗', 'Fiche actuelle : R0 - Trame ↗']);
    expect(r.apres).toEqual({ h1: 'R1 : la découverte', panneau: false, hash: '#fiches-v2?f=r1' });
    expect(erreurs).toEqual([]);
  });

  test('Mails & SMS types : tous les modèles des fiches, titre deviné, filtre par situation, recherche, adresse', async ({ page }) => {
    const erreurs = await ouvrir(page);
    const r = await page.evaluate(async (f) => {
      eval('(' + f + ')')();
      EST_PROPRIO = true; window.__booted = true; FV2 = { vue:'fiches', s:'', q:'', f:'', o:0, c:0, m:'', mq:'' };
      curTab = showTab('fnew');
      const R = document.getElementById('fv2Root');
      R.querySelector('[data-fv2-vue="modeles"]').click();
      const lire = () => [...R.querySelectorAll('.fv2-acc > details')].map(d => d.querySelector('summary span').textContent + ' | ' + d.querySelector('summary small').textContent);
      const tous = lire(), chips = [...R.querySelectorAll('.fv2-chips button')].map(b => b.textContent);
      R.querySelector('[data-fv2-m="prospecte"]').click();
      const pro = lire(), h = location.hash;
      const q = document.getElementById('fv2MQ'); q.value = 'rappel'; q.dispatchEvent(new Event('input', { bubbles: true }));
      const vide = R.querySelector('.fv2-vide') ? R.querySelector('.fv2-vide').textContent : '';
      R.querySelector('[data-fv2-m=""]').click();
      const rappel = lire();
      return { tous, chips, pro, h, vide, rappel };
    }, contenu.toString());
    expect(r.tous).toEqual(['Le vocal | Prise de R0', 'Étape 1 : agenda | R1 - Trame', 'Le SMS | R1 - Trame', 'Écrit pour la v2 | R1 : la découverte']);
    expect(r.chips).toEqual(['Tous', 'Je prospecte', 'J’ai un rendez-vous']);
    expect(r.pro).toEqual(['Le vocal | Prise de R0']);                     // la fiche d'origine, même dans une fusion
    expect(r.h).toBe('#fiches-v2?vue=modeles&m=prospecte');
    expect(r.vide).toBe('Aucun modèle ne correspond.');
    expect(r.rappel).toEqual(['Le SMS | R1 - Trame']);
    expect(erreurs).toEqual([]);
  });

  test('évolutions : accès progressif, lexique, cases à cocher, sommaire, recherche vers la section, récents, outils, objections, avis, mesure', async ({ page }) => {
    const erreurs = await ouvrir(page);
    const r = await page.evaluate(async (f) => {
      eval('(' + f + ')')();
      EST_PROPRIO = true; window.__booted = true; VU = {};
      const F = CONTENU.fiches_v2.fiches.r1;
      Object.assign(F, { coche: true, maj: '2026-12', outils: [{ sim: 'per' }, { doc: 'cloture-pel' }, { sim: 'inconnu' }], objections: ['o1', 'absente'] });
      CONTENU.objections = [{ id: 'o1', o: 'Je dois réfléchir', r: ['Bien sûr, à quoi ?'], tag: 'R2' }];
      CONTENU.fiches_v2.lexique = [{ s: 'R1', d: 'Premier rendez-vous de découverte' }, { s: 'CIF', d: 'Conseiller en investissements financiers' }];
      const usage = []; noterUsage = (t, c) => usage.push(t + ':' + c);
      FV2 = { vue:'fiches', s:'', q:'', f:'r1', o:0, c:0, m:'', mq:'', sec:'', lq:'' }; curTab = showTab('fnew');
      const R = document.getElementById('fv2Root');
      const o = {};
      o.maj = R.querySelector('.fv2-maj').textContent;
      o.min = R.querySelector('.fv2-bref .k').textContent;
      o.outils = [...R.querySelectorAll('.fv2-outil')].map(a => a.getAttribute('href'));
      o.lex = [...R.querySelectorAll('abbr.fv2-lex')].map(a => a.textContent + '=' + a.dataset.def);
      o.som = [...R.querySelectorAll('.fv2-som a')].map(a => a.textContent);
      o.obj = [...R.querySelectorAll('section')].map(x => (x.querySelector('h2') || {}).textContent).filter(Boolean);
      o.objTxt = R.querySelector('section h2 + .fv2-st + .fv2-acc summary span') ? [...R.querySelectorAll('.fv2-acc summary span')].map(x => x.textContent).filter(t => t.startsWith('«')) : [];
      o.cases = R.querySelectorAll('[data-fv2-chk]').length;
      const cb = R.querySelector('[data-fv2-chk]'); cb.click();
      o.coche = { vu: Object.keys(VU.f2c || {}), prog: R.querySelector('.fv2-prog span').textContent, barre: cb.closest('li').classList.contains('fait') };
      o.recents = (VU.f2r || {}).l;
      // avis
      R.querySelector('[data-fv2-vote="0"]').click();
      o.avis = !!R.querySelector('#fv2AvisTxt');
      // recherche : l'extrait mène à la bonne option du choix, section mise en évidence
      fv2Aller({ f: '', q: 'agent' }, true);
      o.res = [...R.querySelectorAll('.fv2-r-s small')].map(x => x.textContent);
      o.mark = (R.querySelector('.fv2-r-s mark') || {}).textContent;
      R.querySelector('.fv2-r-s[data-fv2-sec]').click();
      await new Promise(r => setTimeout(r, 50));
      o.apres = { on: R.querySelector('.fv2-choix .on').textContent, flash: (R.querySelector('.fv2-flash') || {}).textContent };
      fv2Aller({ f: '', q: 'zanzibar' }, true);
      R.querySelector('.fv2-r-s[data-fv2-sec]').click();
      await new Promise(r => setTimeout(r, 50));
      const d = R.querySelector('.fv2-flash'); o.auto = d ? d.tagName + ':' + d.open + ':' + d.querySelector('summary span').textContent : '';
      fv2Aller({ f: '', q: 'introuvablexyz' }, true);
      o.vide = !!R.querySelector('.fv2-vide');
      // accueil : récemment consultées
      fv2Aller({ f: '', q: '' }, true);
      o.rec = [...R.querySelectorAll('.fv2-perso .fv2-puce')].map(a => a.textContent);
      // lexique
      R.querySelector('[data-fv2-vue="lexique"]').click();
      o.lexPage = [...R.querySelectorAll('.fv2-lexl dt')].map(x => x.textContent);
      // accès progressif : r1 verrouillée
      ficheAcces = s => s === 'r1' ? { ok: false, raison: 'S’ouvre quand ton parrain valide ta phase 1', ph: { id: 'p2' } } : { ok: true };
      fv2Aller({ vue: 'fiches', s: 'rdv', f: '', q: '' }, true);
      o.carte = R.querySelector('.fv2-card').className + '|' + R.querySelector('.fv2-card .r').textContent;
      o.ruban = [...R.querySelectorAll('.fv2-ruban a')].map(a => a.textContent);
      o.compte = R.querySelector('.fv2-liste-h span').textContent;
      fv2Aller({ f: 'r1' }, true);
      o.verrou = { ecran: !!R.querySelector('.fv2-verrou [data-mialler="p2"]'), contenu: !!R.querySelector('.fv2-bref') };
      fv2Aller({ vue: 'modeles', f: '' }, true);
      o.mods = [...R.querySelectorAll('.fv2-acc > details summary small')].map(x => x.textContent);
      o.usage = usage.filter((x, i) => usage.indexOf(x) === i);
      o.lib = [fv2LibUsage('f:r1'), fv2LibUsage('q:zz'), fv2LibUsage('a-:r1')];
      return o;
    }, contenu.toString());
    expect(r.maj).toBe('Mise à jour : décembre 2026');
    expect(r.min).toBe('En bref · 1 min');
    expect(r.outils).toEqual(['#ressources?outil=per', '#ressources?s=courriers&modele=cloture-pel']);
    expect(r.lex).toEqual(['R1=Premier rendez-vous de découverte', 'CIF=Conseiller en investissements financiers']);   // une fois chacun, pas dans le titre
    expect(r.som).toEqual(['L’essentiel', 'Modèles à copier', 'Pièges', 'Les objections fréquentes', 'Cas particuliers']);
    expect(r.obj).toContain('Les objections fréquentes');
    expect(r.cases).toBe(3);                                                  // seulement le premier bloc d'étapes
    expect(r.coche.prog).toBe('1 / 3 fait');
    expect(r.coche.barre).toBe(true);
    expect(r.coche.vu).toEqual(['r1#b-0-0-0']);
    expect(r.recents).toEqual(['r1']);
    expect(r.avis).toBe(true);
    expect(r.res).toEqual(['Statut › Agent']);
    expect(r.mark).toBe('agent');
    expect(r.apres).toEqual({ on: 'Agent', flash: 'étape agent' });
    expect(r.auto).toBe('DETAILS:true:Le déroulé');                         // fiche non réécrite : la section s'ouvre aussi
    expect(r.vide).toBe(true);
    expect(r.rec).toEqual(['R0 : décrocher le R1', 'R1 : la découverte']);   // la plus récente d'abord
    expect(r.lexPage).toEqual(['CIF', 'R1']);
    expect(r.carte).toBe('fv2-card verrou|S’ouvre quand ton parrain valide ta phase 1.');
    expect(r.ruban).toEqual(['R0', '🔒 R1']);
    expect(r.compte).toBe('1 fiche · 1 encore à débloquer');
    expect(r.verrou).toEqual({ ecran: true, contenu: false });
    expect(r.mods).toEqual(['Prise de R0']);                                  // modèles d'une fiche verrouillée retirés
    expect(r.usage).toEqual(expect.arrayContaining(['v2:f:r1', 'v2:a-:r1']));
    expect(r.lib).toEqual(['🧪 R1 : la découverte', '🧪 🔎 « zz »', '🧪 👎 R1 : la découverte']);
    expect(erreurs).toEqual([]);
  });
});

test.describe('Fiches v2 : morceaux repris (07/12/2026)', () => {
  test('« intro » reprend ce qui précède le premier titre sans l’En bref ; « extrait » affiche une section en clair', async ({ page }) => {
    const erreurs = await ouvrir(page);
    const r = await page.evaluate(() => {
      CONTENU = Object.assign(CONTENU || {}, {
        pages: {
          a: { t: 'A', n: 1, h: '<div class="callout c-blue_bg"><span class="ico">🎯</span><div><p><b>En bref :</b> bref A.</p></div></div><p>Vidéo tuto.</p><h2 id="s-1">1. Un</h2><p>Section un.</p><h2 id="s-2">2. Deux</h2><p>Section deux.</p>' },
          b: { t: 'B', n: 2, h: '<div class="callout c-blue_bg"><span class="ico">🎯</span><div><p><b>En bref :</b> bref B.</p></div></div>' },
        },
        fiches_v2: { situations: [{ id: 'x', t: 'X', items: [{ slugs: ['a'] }, { slugs: ['b'] }] }],
          fiches: { a: { t: 'A2', bref: 'b', blocs: [{ k: 'extrait', t: 'Clair', src: { h2: 's-2' } }, { k: 'plus', items: [{ t: 'Intro', src: { intro: true } }, { t: 'Vide', src: { slug: 'b', intro: true } }] }] } } },
      });
      EST_PROPRIO = true; FV2 = { vue:'fiches', s:'', q:'', f:'a', o:0, c:0, m:'', mq:'' }; curTab = showTab('fnew');
      const R = document.getElementById('fv2Root');
      return { extrait: R.querySelector('.fv2-texte').textContent, plus: [...R.querySelectorAll('.fv2-acc > details > .nc')].map(x => x.textContent.trim()) };
    });
    expect(r.extrait).toBe('Section deux.');
    expect(r.plus).toEqual(['Vidéo tuto.', 'Morceau introuvable dans la fiche actuelle.']);
    expect(erreurs).toEqual([]);
  });
});
