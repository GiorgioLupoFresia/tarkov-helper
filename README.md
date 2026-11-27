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

## Limiti noti

- Il prezzo dell'arma è quello del corpo base; le statistiche sono calcolate con le formule standard (ergonomia sommata,
  rinculo moltiplicato per la somma dei modificatori).
- I plate carrier sono considerati vuoti: le piastre vengono scelte e pagate a parte.
- Il percorso delle quest è in linea d'aria (non considera muri o piani). Alcuni obiettivi non hanno coordinate nei dati.

Dopo un aggiornamento dei file, aumenta il numero `?v=` in `index.html` per costringere il browser a ricaricare gli script.

## Struttura

- `index.html`, `css/style.css`
- `js/data.js` – download/cache dei dati, prezzi, impostazioni
- `js/frontier.js` – ottimizzazione costo/punteggio (frontiera di Pareto)
- `js/weapon.js`, `js/gear.js`, `js/quests.js`, `js/hideout.js` – i moduli
- `vendor/leaflet` – libreria per le mappe

Dati e mappe: [tarkov.dev](https://tarkov.dev). Progetto personale non affiliato a Battlestate Games.
