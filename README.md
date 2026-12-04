# Tarkov Helper

Web app locale per Escape from Tarkov (PvP): build delle armi, equipaggiamento e quest, con i prezzi aggiornati di tarkov.dev.

## Avvio

Doppio clic su `avvia.bat`: parte un piccolo server locale (Python) e si apre il browser su http://localhost:8765.
In alternativa apri `index.html` direttamente con Chrome o Edge.

Al primo avvio vengono scaricati circa 30 MB di dati da `json.tarkov.dev`, poi salvati nel browser:
i prezzi si aggiornano da soli ogni 2 ore, il resto una volta al giorno. Il pulsante **Aggiorna dati** forza il download.

## Moduli

1. **Build armi**: cerca l'arma scrivendone il nome, scegli budget, distanza di ingaggio (corta / media / lunga) e
   priorità (ergonomia ↔ rinculo). Il programma esplora l'albero degli slot dell'arma e trova le combinazioni migliori
   entro il budget (migliore, bilanciata, più economica), rispettando pezzi obbligatori e incompatibilità.
   La distanza decide il tipo di ottica (1x / 2x–6x / 4x e oltre) e cosa conta di più: ergonomia e leggerezza (corta),
   precisione della canna e velocità del proiettile (lunga). Sotto l'elenco dei pezzi c'è la build montata (schema degli
   slot) con il confronto rispetto all'arma base. Con "escludi" scarti un pezzo e ricalcoli.
2. **Equipaggiamento**: armatura o tattico corazzato + piastre, tattico, elmetto + cuffie compatibili e zaino, ottimizzati
   sul budget con cursori per protezione, mobilità e capienza. Piastra frontale e posteriore obbligatorie, laterali mai di
   classe superiore alla frontale. Può sottrarre il costo della build arma.
   Sezioni catalogo: **Caschi** e **Armature** filtrati per classe minima e ordinati per prezzo (per i plate carrier il
   totale include le piastre più economiche della classe scelta), **Tattici** e **Zaini** per capienza minima.
3. **Quest**: selezioni le quest (filtri per trader, mappa, Kappa, livello); ottieni la lista degli oggetti (FIR o
   acquistabili, con costo), le chiavi e gli oggetti quest, e per ogni mappa i punti degli obiettivi con un percorso
   consigliato. Clicca sulla mappa per impostare il punto di spawn e scegli l'estrazione finale.

   Con ✓ segni una quest come completata (vengono segnate anche tutte quelle precedenti); il filtro "Stato" mostra le
   quest da fare, disponibili ora (prerequisiti, livello e trader OK), bloccate (con il motivo) o completate.
4. **Hideout**: imposti il livello attuale di ogni stazione; per il prossimo livello vedi requisiti (stazioni, trader,
   skill) e oggetti, e una lista unica di cosa procurarti (solo prossimo livello o fino al massimo), con FIR e costi.

Nel **Profilo** imposti livello PMC, uso del Flea e livello fedeltà di ogni trader (tutti i calcoli usano solo oggetti
che puoi davvero comprare) e vedi il riepilogo dei progressi. Nella sezione **Quest completate** spunti le quest già fatte
(spuntandone una si segnano anche le precedenti): il programma sa così quali quest sono sbloccate e quali offerte dei
trader legate alle quest puoi comprare (un'offerta "(quest)" conta solo se hai completato la quest che la sblocca).

Sia nel tab Quest sia nel Profilo le quest di ogni trader sono raggruppate per **loyalty level** (LL1–LL4, come in gioco:
il dato viene dal campo "LL requirement" della wiki, le quest di una catena ereditano il LL della precedente) e hanno
etichette di **importanza**: Kappa, sblocca un trader, sblocca offerte, sblocca craft, sblocca molte altre quest.
Con i filtri "Loyalty level" e "Importanza" trovi subito, ad esempio, le quest essenziali di LL2.

**Requisiti delle quest**: oltre ai dati di tarkov.dev il programma legge dalla wiki i requisiti mancanti
(quest precedenti, "una tra A / B / C", LL con più trader, livello, "accetta prima X") e i passaggi della storia.
I requisiti non verificabili (Scav karma, edizione del gioco, eventi) si confermano a mano con "ce l'ho".

**Storia principale** (nel Profilo): i 10 capitoli dalla wiki, con tutti gli obiettivi da spuntare. Le quest che
richiedono un passaggio della storia (es. War Never Changes con il capitolo Boreas) si sbloccano quando lo segni. Il profilo è salvato nel browser: usa **Esporta profilo**
per farne un backup su file e **Importa profilo** per ripristinarlo o spostarlo su un altro PC.

**Importa dai log del gioco** (Profilo → Quest completate): scegli la cartella `Logs` del gioco
(es. `C:\Battlestate Games\Escape from Tarkov\Logs`). Il programma legge i file *push-notifications* nel browser,
senza caricarli da nessuna parte, e segna le quest completate (comprese le precedenti); opzionalmente mette nel planner
quelle accettate ma non finite. Si possono ignorare i log precedenti a una data (es. dopo un wipe).

## Strumenti

- **Munizioni**: tutte le munizioni per calibro con danno, penetrazione, danno all'armatura, frammentazione, velocità,
  rinculo ed efficacia contro le classi 1–6; prezzo migliore a colpo e, cliccando la riga, tutte le opzioni d'acquisto
  (trader con LL, Flea, confezioni, baratti) con quello che manca per sbloccarle.
- **Mappe**: estrazioni (PMC, Scav, a pagamento), transiti, boss con probabilità di spawn e scorta, contenitori di loot
  per tipo, campi minati e porte chiuse con la chiave.
- **Craft**: profitto all'ora dei craft dell'hideout con i tuoi livelli, e i baratti dei trader più convenienti del Flea.
- **Cultisti**: la combinazione più economica di massimo 5 oggetti che raggiunge la soglia del Cerchio dei cultisti
  (350.001 / 400.000 ₽ di valore base, amuleto +15%), anche usando oggetti che hai già.
- **Oggetti**: "lo tengo o lo vendo?" (a cosa ti serve ancora un oggetto e dove venderlo/comprarlo), lista unica degli
  oggetti FIR da conservare per quest e hideout, e arbitraggio trader ↔ Flea.

## Limiti noti

- Prezzo Flea = media delle ultime 24 ore (impostabile). Le vendite sul Flea sono calcolate al netto della commissione
  (formula del gioco, senza bonus dell'Intelligence Center).
- Per gli oggetti che tarkov.dev segna come non vendibili sul Flea (molte munizioni) il prezzo Flea non esiste nei dati:
  compare come "prezzo non noto" e puoi inserire il prezzo che vedi in gioco (Munizioni / Oggetti), usato ovunque.
- Build armi: i pezzi di serie sono inclusi con l'arma (costo zero); il prezzo dell'arma è il più basso tra arma e preset di serie.

- I prezzi Flea vengono usati solo se l'oggetto è stato visto sul Flea nelle ultime 6 ore con almeno 3 offerte
  (disattivabile nel Profilo): un prezzo più vecchio o con 1–2 offerte spesso non è più disponibile in gioco.

- Le statistiche delle build usano le formule del gioco (verificate su tutti i 164 preset di serie).
- I plate carrier sono considerati vuoti: le piastre vengono scelte e pagate a parte.
- Il percorso delle quest è in linea d'aria (non considera muri o piani). Alcuni obiettivi non hanno coordinate nei dati.

Dopo un aggiornamento dei file, aumenta il numero `?v=` in `index.html` per costringere il browser a ricaricare gli script.

## Struttura

- `index.html`, `css/style.css`
- `js/data.js` – download/cache dei dati, prezzi, impostazioni
- `js/frontier.js` – ottimizzazione costo/punteggio (frontiera di Pareto)
- `js/weapon.js`, `js/gear.js`, `js/quests.js`, `js/hideout.js`, `js/story.js` – build, equipaggiamento, quest, hideout, storia
- `js/ammo.js`, `js/maps.js`, `js/crafts.js`, `js/cultist.js`, `js/items.js` – strumenti
- `vendor/leaflet` – libreria per le mappe

Dati e mappe: [tarkov.dev](https://tarkov.dev). Progetto personale non affiliato a Battlestate Games.
