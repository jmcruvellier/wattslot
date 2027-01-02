# Changelog

## 1.1.1

### English

**WattSlot 1.1.1 makes the new interface lighter and corrects what the first days of 1.1.0 revealed, above all around midnight.**

**Nothing to do when updating.** Your settings, your history and your plan are kept. The previous interface stays available in **Settings › Display › Interface**.

- **Lighter screens**
  - **Now**, **Day** and **Week**: quieter curves, more room for the timeline, and **Measured** and **Planned** on the right of every chart.
  - **Week**: temperatures, best hours of sun and warnings are on the line of each day, and an appliance without a sensor that you announced appears among the starts. Once its hours have passed it stays there, at the time when the consumption of the home really rose (≈ 4:15), or *Not confirmed* when nothing shows it. Yesterday and today also show the estimated runs that nobody announced, and the timeline gives the same time. Two cycles of the same appliance each keep their own state.
  - **Coming up** keeps the next actions only. A postponed appliance is put back from the **Requests** of the day, and a confirmed start is undone from its line or by tapping its cycle.
  - No more messages under the house on **Now**: a problem is counted on **Settings** and listed in **Settings › Status**, and the warnings of the plan are in **Day**.
  - The timeline shows the full charge of the battery on the battery's own line, and draws again the links between two appliances that follow each other.
  - On a computer, much less scrolling: the house stands beside the cost of the day, and **Settings** are tighter on small screens.
  - **Why this plan?** and the **Forecast** tab no longer repeat each other: the first gives the reasons, device by device in the order of the day, the second gives the figures. **Change the time** is only offered for a device that has not started.
  - On a phone, the menu follows the same order as on a computer: **Schedule**, **Report**, **Devices**, **Run a device**, **Settings**. In the **Forecast** tab, the confidence and the accuracy stand beside their titles.
  - The window of **Data up to date** has two groups, the data and the plan, each with its own button. The button shows the progress, and the window no longer changes height.

- **New: Tracking**
  - A **Tracking** button, to the right of **Devices**: what the sun and the battery saved, and how reliable the forecasts were, by day, week, month or year. Touch a bar to choose its period.
  - Enter what the installation cost, and the grants, in **Settings › Price of the installation**: a gauge shows the part already covered and, after twelve months of measurements, the year when it will be. This price changes nothing in the plan.
  - The report and the reliability of each day are now kept for good. Reliability starts with the days whose first forecast was kept; older days are not rebuilt.
  - **What weighed most** shows, over the period, whether the sun, the home or the battery lowered the reliability of the forecasts, with one chart for each: hour by hour, day by day or month by month. For a day, a box also gives the cause, and the charts mark the hours concerned.
  - The day you chose follows you between **Day**, **Week**, **Month** and **Year**, which share the same layout: nothing moves from one period to another, judged or not.
  - **Report** has a **Week**, and its **Devices** tab says what each device paid to the grid and what the sun and the battery saved it. The total is the saving of the home.
  - On a phone, the menu has six buttons: each one takes the width of its name, and no word is cut.

- **The log of a device is finally used**
  - The notes of a cycle, and those of its day, are shown with it in **Cycles** and in **Normal?**. **Add a note** starts from the cycle you are looking at.
  - A note can cover several days, or be for one cycle when the appliance ran more than once that day. It can also be edited.
  - Your answer to **Normal?** is shown again on its cycle, and a cycle judged normal is no longer drawn as an alert. An old explanation is no longer offered after a fault.

- **New: the requests of the day**
  - A **Requests** tab in **Day** and in **Report** gathers what is still to start, postponed, finished and cancelled, with the actions of each request in place. Its badge counts the ones still open.
  - A finished request gives the real times, duration, energy, self-sufficiency and cost of its cycle, and opens it. Self-sufficiency is split into direct solar and battery. It was called "solar" although it already counted the battery, in the devices of **Report** too. When nothing is left to start, a summary adds up the day.
  - **Run a device** asks for an appliance in one tap, and tapping a cycle on the timeline shows what you can do with it.

- **New: why the forecast was off**
  - **Observed accuracy** explains before it counts: what strayed from the forecast in a few sentences, then the grid purchase and each quantity, with **Measured** and **Planned** side by side. For each quantity that was badly forecast, up to three ranges of hours say what the battery and the appliances did. A well forecast day simply says so.
  - A charge of the battery from the grid, a cycle moved or requested during the day, an appliance that did not run and a consumption that no tracked device explains are told apart. Nothing is presented as a cause without a measurement or a decision behind it.
  - The first forecast of the day now keeps the planned hours of each appliance. Days that started before the update do not have them, and the window says so.
  - The first forecast of each day is kept 90 days, with what was decided afterwards, so a past day can still be compared with it. It starts with the day before the update: older days are not rebuilt.
  - The percentage and the level (good, fair, poor) now use the same base, so a day can change level. The quantities are listed from the largest gap to the smallest.
  - An energy gap is the difference between the two values you read. For the battery levels, the table says "Higher" or "Lower" instead of points.

- **New: devices behind another one**
  - A device plugged in behind another one, as set in the Energy dashboard of Home Assistant (*upstream device*), counts once: it was counted twice in the total of the tracked devices, and the unattributed consumption was too low by as much. Past days, months and years are recomputed with the current links, so these figures can change.
  - **Devices** and **Report** show it under its upstream device, whose page gives the consumption not broken down. The Assistant knows the link too.
  - The advised prompt of the Assistant has one more line, so that a question about what a device used on a day is always looked up. Copy it again into your conversation agent (**Settings › Assistant**).
  - A meter that has stopped moving for 14 days after counting almost every day is said to be *unchanged since* that day, with an invitation to check its sensor. Its consumption is then unknown, on its page and for the Assistant, instead of zero.

- **New: what the unattributed consumption is made of**
  - "Not measured" becomes **Unattributed consumption** in **Report**: it is measured for the home, but no tracked device explains it.
  - A chart shows the hours it falls in, or the months for a year. Below it, WattSlot tells apart the background, what comes back at the same hours, the occasional peaks and the rest.
  - This is an estimate from the 28 closest measured days. It never names an appliance, and the totals and costs do not change.

- **New: speak to the Assistant**
  - A microphone in the question box turns your voice into text, with the speech engine of Home Assistant or with Open WebUI. You read the text before sending it, and WattSlot does not keep the sound.
  - It needs an https address. Choose who transcribes your voice in **Settings › Assistant**, which also says what is missing.
  - While the Assistant prepares its answer, three dots stand where the answer will be written, without moving the conversation.
  - The API key of Open WebUI no longer follows a redirect to another server.

- **New: devices without a sensor**
  - A device that nothing measures (air conditioning, oven…) can be declared in **Devices**, **No sensor** tab, with its usual hours. **Report** then gives it a share of the unattributed consumption, always marked as an estimate; the total of the home does not change.
  - When a consumption often comes back at the same hours, **Report** shows it and asks whether you know the device. It never guesses which one. A badge on **Devices** shows it from any screen until you answer.
  - Past reports only change if you ask for it, after a preview. A sensor added later takes over from its first reading.
  - The timeline shows them too, hatched: at the hours to come, the share that the expected curve already holds; afterwards, the estimate of the day, or nothing if the consumption was not there.
  - For today or one of the next six days, say that such a device will not run, or at what hours it will: **Day**, **Requests** tab, or a tap on its block. The expected consumption follows and the plan is computed again. The usual pattern does not change.
  - What you announced also has its card in **Coming up**, and is listed in the **Today's recommendation** and **This week's plan** notifications. In **Settings › Notifications**, **"Start X at 14:00"** can also notify you before its start: this option is off by default.
  - The planning does not choose their hours.
  - The Assistant gives these estimates too, and says that they are not measured.

- **New: a type and an icon for each appliance**
  - 23 more types: hob, oven, microwave, refrigerator, freezer, wine cooler, television, computer, heat pump, electric bike… for tracked appliances and for those without a sensor. Only the name of the type and the icon change: sensors, settings and plan stay the same.
  - **Devices** suggests types from the names of your appliances. You check them, correct them and apply them; nothing is saved without you. The devices whose names say nothing are listed below, and later from a link in **Monitored**.
  - The list of types is sorted by family and can be searched with everyday words.
  - In the application, the assistant understands these types: *"How much did my TVs use yesterday?"* gives each television and their total.
  - **Before going back to an older version**, restore a backup made before you chose these types: older versions cannot read them.
- **New: your panels on the roof**
  - Give the location and the number of panels of each solar installation (**Settings**, **Your home**, **Solar panels**): the house of **Now** shows your panels, grouped by location, each filled with what it produces, moving smoothly from one reading to the next. The forecast does not change.
  - Choose where each group stands, and the order of its panels, in the new **On the roof** tab of a solar installation. Its other settings, sensors, name and type are now in its card, in **Your home**.

- **New: the sky around the house**
  - On **Now**, the light on the house follows the real sunrise and sunset, and the sky follows the last reading of your weather entity: clouds, fog, rain, snow and wind. The four values and the panels stay readable, and nothing moves if your device asks for reduced motion.
  - The olive tree and the plants sway with the wind, which also ruffles the pool and carries leaves from 20 km/h, more and more as it gets stronger. It is the current wind of your weather entity: without a speed, none of this moves.
  - Double-click the house, or double-tap it on a phone, to see it in full screen with its four values. Do the same again to come back.
  - The moving house needs far less work from the device. If it is still too slow, as on some smart displays, what moves is drawn less finely, then stopped step by step, the pool last.

- **Clearer words**
  - "Favourable solar production from 9:00 to 15:00" replaces "best sun": these hours come from the expected output of your panels, not from the state of the sky.
  - When a day costs more than it would without the sun and the battery, WattSlot no longer says "thanks to" them. It says whether the figure is measured so far, expected or final, and names the charge of the battery from the grid only when that charge explains it.
  - The saving shown beside two costs is always the difference between the two amounts you read, and its percentage follows.
  - An appliance that has just stopped is said to have "just stopped", no longer "end to be confirmed". A cycle longer than expected says by how much.
  - "Today" and "this month" replace "in progress" in the tables of an appliance.
  - The first steps say what WattSlot really does: it suggests when to start your appliances and foresees what the battery will do. It does not start your appliances, and acts on the battery only through a script you choose.
  - **Settings › Notifications** says that only the resource alerts are on by default, and that nothing is sent until a device is chosen. The help of the battery script names the right button, and says that the automatic choice is for today or tomorrow.

- **Fixed: midnight**
  - The plan no longer disappears for a minute when the day changes, even if the calculation fails.
  - A cycle that runs past midnight is followed to its end, with its real duration, energy and curve. The last 30 nights are measured again.
  - The next day, the timeline gives its real end and no longer says it is still running.
  - The timeline of a past day gives the real start of a cycle begun the evening before, *22:00 (the day before) to 2:04*, and its whole energy. Yesterday showed a start just after midnight, and older days did not show the end of the cycle at all.

- **Fixed: measurements**
  - A pause of five minutes at most in a cycle is no longer taken for a stop.
  - A pool filtration started by hand is shown running at once, with each of its speeds, and no longer as finished. The words of the plan say that no running hours are planned, no longer that it is off all day.
  - The tile of a finished pool filtration gives the start of the whole run, as its page does, no longer that of its last speed.
  - The curve of a running cycle no longer drops at each quarter of an hour, and ends on the power of the moment. The page of a pool filtration shows its power through the day, one colour for each speed; the few negative watts of a sensor at rest count as zero.
  - The house no longer falls to 0 W between two readings of a meter. The measured curve of the day no longer ends at 0 either, when a meter counts in large steps, when off-peak hours begin or when the battery hands over to the grid. The solid line then waits for the next reading of the meter. When peak and off-peak hours take turns, it no longer shows half of the real power, then too much.
  - The direction of the battery is checked before it is shown. After the update, **≈** or a dash can appear for a few minutes at its next charge or discharge.
  - A battery whose level barely moves all day is said to be *steady around 11%*, no longer at its peak at a time that means nothing.

- **Fixed: costs**
  - Every amount follows one rule, on the screens, in the Assistant and in the notifications: *€0.00* only when nothing was paid, *< €0.01* under one cent, and a cost that is not known is never shown as zero.
  - The cost of the day is the same everywhere. The previous interface and the Assistant kept the forecast for the last hours of the plan, even once measured: the cost of a finished day could be several cents off. The `cost_eur` and `grid_import_kwh` attributes of `sensor.wattslot_plan_today` follow.
  - "Rest of the day" no longer counts the subscription of the whole day.
  - A postponed appliance or a full charge of the battery that costs less than one cent more says so, instead of "no extra cost".
  - The comparison with yesterday is the difference between the two amounts you read, or "Same cost as yesterday".

- **Fixed: energy, percentages, times and charts**
  - In the grid, sun and battery windows, *Open its page* no longer covers the scale of the chart: it is now next to the title.
  - Above the curves of the day, the weather of the current part of the day stands out in bold, no longer greyed until its measurement arrives.
  - Below 1 kWh, an energy is written with two decimals: 0.05 kWh sent to the grid read *0.1 kWh*, twice as much. In the forecast table, a gap below 0.1 kWh reads *Minimal*, and no gap at all *Same*.
  - A tiny amount of energy reads *< 0.01 kWh* everywhere, no longer *0.00 kWh*. A tiny or nearly whole share reads *< 1%* or *> 99%*, so *100%* solar means that nothing was bought.
  - The notifications, the words of the plan and the Assistant write numbers, percentages, times and durations as the screens do.
  - The Assistant gives the same solar production for the day as **Report**.
  - *"What share did I buy from the grid?"* now gets a percentage, the one of **Report**, and not only kWh.
  - *"And the month before?"* now starts from the month you were talking about, and no longer from today. A question asked from the report of a week is about that week, and no longer about the whole month.
  - The comparison of the first forecast with the measurements covers the whole day, from 0:00 to 24:00. In the current hour, its bubble gives the powers the curve draws, then the energy so far. A tiny export no longer adds a negative mark to the axis of the grid. After the last measurement, the curve of today goes on until midnight with the current forecast of the plan, in dots, and the first forecast is now drawn in grey.
  - In the figures of today, the difference with the first forecast no longer seems to contradict **Observed accuracy**. There are now two: *Measured difference*, over the hours already measured, and *Expected difference*, at the end of the day. Tap a measured difference to read the two values compared.
  - The charts of cost always show cents, or whole amounts, with the currency on its usual side.
  - A slot or a period that ends at midnight ends at *24:00*, no longer *0:00*, and large numbers of hours have a thousands separator.
  - **Report** explains its self-sufficiency: it counts the sun only, directly or through the battery. When the battery also gave back energy bought from the grid, a line says how much of it came from the grid.
    The expected self-sufficiency of tomorrow and the days after no longer takes that energy, still in the battery at midnight, for sun.
  - On a phone, the bubble of a chart read by sliding a finger closes as soon as you touch elsewhere or scroll the page. It stayed open.
  - On a phone, touching a chart at the bottom of a page no longer makes the page jump up.
  - In Home Assistant, `sensor.wattslot_plan_today` gives the measured end of a finished cycle, no longer its planned end.
  - In Home Assistant, once nothing is left to start today, `sensor.wattslot_next_action` announces the first start of the coming night, as **Now** does, instead of being unavailable. **If an automation reads "unavailable" as "nothing left today", make it read `sensor.wattslot_plan_today` instead**: it is then 0.

- **Fixed: plan**
  - The expected consumption follows a new habit, such as heating that starts, in one to two weeks instead of six. The rhythm of the week is kept, and it needs six weeks of history.
  - The charge of the battery from the grid is no longer counted in the expected consumption of the house. The estimated savings go down a little as a result.
  - The other starts proposed for an appliance never come before the end of the one it follows.
  - A little energy goes to the grid at any sunny hour, with or without a battery. The forecast learns it from your measurements of the last 28 days, instead of often announcing 0 sent to the grid. The charts draw it below zero in a colour of its own, however small.

- **Fixed: speed**
  - A page opened while WattSlot is reading your history, above all in the minutes after a restart, waits much less. It could stay on *Loading…* for several seconds.

- **Also**: the *What's new* window no longer shows a needless scroll bar, and the server's libraries are up to date.

### Français

**WattSlot 1.1.1 allège la nouvelle interface et corrige ce que les premiers jours de la 1.1.0 ont révélé, surtout autour de minuit.**

**Rien à faire à la mise à jour.** Vos réglages, votre historique et votre plan sont conservés. L'ancienne interface reste disponible dans **Réglages › Affichage › Interface**.

- **Des écrans plus légers**
  - **Maintenant**, **Journée** et **Semaine** : des courbes plus discrètes, plus de place pour la frise, et **Mesuré** et **Prévu** à droite de chaque graphique.
  - **Semaine** : températures, heures de soleil favorables et avertissements sont sur la ligne de chaque jour, et un appareil sans capteur dont vous avez annoncé la marche figure parmi les départs. Ses heures passées, il y reste, à l'heure où la consommation de la maison est vraiment montée (≈ 4h15), ou *Non confirmé* si rien ne le montre. Hier et aujourd'hui montrent aussi les marches estimées que personne n'avait annoncées, et la frise donne la même heure. Deux cycles du même appareil gardent chacun leur état.
  - **À venir** ne garde que les prochaines actions. Un appareil reporté se remet depuis les **Demandes** du jour, et un départ confirmé s'annule depuis sa ligne ou en touchant son cycle.
  - Plus de message sous la maison dans **Maintenant** : un problème est compté sur **Réglages** et détaillé dans **Réglages › État**, et les avertissements du plan sont dans **Journée**.
  - La frise montre la charge complète de la batterie sur la ligne de celle-ci, et dessine de nouveau les liens entre deux appareils qui se suivent.
  - Sur ordinateur, beaucoup moins de défilement : la maison se place à côté du coût du jour, et les **Réglages** sont plus resserrés sur les petits écrans.
  - **Pourquoi ce plan ?** et l'onglet **Prévu** ne se répètent plus : le premier donne les raisons, appareil par appareil dans l'ordre de la journée, le second donne les chiffres. **Changer l'heure** n'est proposé que pour un appareil qui n'est pas parti.
  - Sur téléphone, le menu suit le même ordre que sur ordinateur : **Planning**, **Bilan**, **Appareils**, **Faire tourner**, **Réglages**. Dans l'onglet **Prévu**, la confiance et la précision sont à droite de leurs titres.
  - La fenêtre de **Données à jour** a deux groupes, les données et le planning, chacun avec son bouton. L'avancement se lit dans le bouton, et la fenêtre ne change plus de hauteur.

- **Nouveau : le Suivi**
  - Un bouton **Suivi**, à droite d'**Appareils** : ce que le soleil et la batterie ont économisé, et si les prévisions étaient fiables, par jour, semaine, mois ou année. Touchez une barre pour choisir sa période.
  - Saisissez ce que l'installation a coûté, et les aides, dans **Réglages › Prix de l'installation** : une jauge montre la part déjà couverte et, après douze mois de mesures, l'année où elle le sera en entier. Ce prix ne change rien au plan.
  - Le bilan et la fiabilité de chaque jour sont désormais gardés pour de bon. La fiabilité commence aux jours dont la première prévision a été gardée ; les plus anciens ne sont pas reconstruits.
  - **Ce qui a le plus pesé** montre, sur la période, qui du soleil, de la maison ou de la batterie a fait baisser la fiabilité des prévisions, avec un graphique pour chacun : heure par heure, jour par jour ou mois par mois. Pour un jour, un encadré en donne aussi la cause, et les graphiques marquent les heures concernées.
  - Le jour choisi vous suit entre **Jour**, **Semaine**, **Mois** et **Année**, qui ont la même disposition : rien ne bouge en passant d'une période à l'autre, jugée ou non.
  - **Bilan** a une **Semaine**, et son onglet **Appareils** dit ce que chaque appareil a payé au réseau et ce que le soleil et la batterie lui ont économisé. Le total est l'économie de la maison.
  - Sur téléphone, le menu a six boutons : chacun prend la largeur de son nom, et aucun mot n'est coupé.

- **Le carnet d'un appareil sert enfin**
  - Les notes d'un cycle, et celles de sa journée, s'affichent avec lui dans **Cycles** et dans **Normal ?**. **Ajouter une note** part du cycle que vous regardez.
  - Une note peut couvrir plusieurs jours, ou concerner un cycle précis si l'appareil a tourné plusieurs fois ce jour-là. Elle peut aussi être modifiée.
  - Votre réponse à **Normal ?** est rappelée sur son cycle, et un cycle jugé normal n'est plus dessiné comme une alerte. Une ancienne explication n'est plus proposée après un défaut.

- **Nouveau : les demandes du jour**
  - Un onglet **Demandes**, dans **Journée** et dans **Bilan**, réunit ce qui reste à lancer, ce qui est reporté, terminé ou annulé, avec les actions de chaque demande sur place. Sa pastille compte celles qui restent ouvertes.
  - Une demande terminée donne les heures réelles, la durée, l'énergie, l'autonomie et le coût de son cycle, et l'ouvre. L'autonomie se partage entre soleil direct et batterie. Elle s'appelait « solaire » alors qu'elle comptait déjà la batterie, y compris dans les appareils du **Bilan**. Quand plus rien n'est à lancer, un résumé fait le total du jour.
  - **Faire tourner** demande un appareil d'un toucher, et toucher un cycle sur la frise montre ce que vous pouvez en faire.

- **Nouveau : pourquoi la prévision s'est écartée**
  - **Précision constatée** explique avant de chiffrer : ce qui s'est écarté de la prévision en quelques phrases, puis l'achat au réseau et chaque grandeur, **Mesuré** et **Prévu** côte à côte. Pour chaque grandeur mal prévue, trois plages d'heures au plus disent ce qu'ont fait la batterie et les appareils. Une journée bien prévue le dit simplement.
  - Une charge de la batterie depuis le réseau, un cycle déplacé ou demandé dans la journée, un appareil qui n'a pas tourné et une consommation qu'aucun appareil suivi n'explique sont distingués. Rien n'est présenté comme une cause sans mesure ni décision derrière.
  - La première prévision du jour garde désormais les heures prévues de chaque appareil. Les jours commencés avant la mise à jour ne les ont pas, et la fenêtre le dit.
  - La première prévision de chaque jour est gardée 90 jours, avec ce qui a été décidé ensuite : un jour passé peut encore lui être comparé. L'historique commence à la veille de la mise à jour, les jours d'avant ne sont pas reconstitués.
  - Le pourcentage et le niveau (bonne, moyenne, faible) se calculent maintenant sur la même base : un jour peut donc changer de niveau. Les grandeurs sont classées de l'écart le plus important au plus faible.
  - Un écart d'énergie est la différence entre les deux valeurs que vous lisez. Pour les niveaux de la batterie, le tableau dit « Plus élevé » ou « Plus faible » au lieu de points.

- **Nouveau : des appareils derrière un autre**
  - Un appareil branché derrière un autre, comme réglé dans le tableau Énergie de Home Assistant (*appareil en amont*), compte une seule fois : il l'était deux fois dans le total des appareils suivis, et la consommation non attribuée était trop faible d'autant. Les jours, mois et années passés sont recalculés avec les liens actuels : ces chiffres peuvent donc changer.
  - **Appareils** et **Bilan** le montrent sous son appareil en amont, dont la fiche donne la consommation non détaillée. L'Assistant connaît aussi ce lien.
  - Le prompt conseillé de l'Assistant compte une ligne de plus, pour qu'une question sur ce qu'un appareil a consommé un jour soit toujours cherchée. Recopiez-le dans votre agent de conversation (**Réglages › Assistant**).
  - Un compteur qui n'avance plus depuis 14 jours, après avoir compté presque chaque jour, est dit *inchangé depuis* ce jour-là, avec une invitation à vérifier son capteur. Sa consommation est alors dite inconnue, sur sa fiche et par l'Assistant, au lieu de zéro.

- **Nouveau : de quoi est faite la consommation non attribuée**
  - « Non mesuré » devient **Consommation non attribuée** dans **Bilan** : elle est mesurée pour la maison, mais aucun appareil suivi ne l'explique.
  - Un graphique montre à quelles heures elle tombe, ou les mois pour une année. Dessous, WattSlot distingue le fond, ce qui revient aux mêmes heures, les pics ponctuels et le reste.
  - C'est une estimation d'après les 28 jours mesurés les plus proches. Elle ne nomme jamais un appareil, et les totaux comme les coûts ne changent pas.

- **Nouveau : parler à l'Assistant**
  - Un micro dans la saisie transforme votre voix en texte, avec le moteur vocal de Home Assistant ou avec Open WebUI. Vous relisez le texte avant de l'envoyer, et WattSlot ne garde pas le son.
  - Il faut une adresse en https. Choisissez qui transcrit votre voix dans **Réglages › Assistant**, qui dit aussi ce qui manque.
  - Pendant que l'Assistant prépare sa réponse, trois points s'affichent là où elle s'écrira, sans déplacer la conversation.
  - La clé d'API d'Open WebUI ne suit plus une redirection vers un autre serveur.

- **Nouveau : les équipements sans capteur**
  - Un équipement que rien ne mesure (climatisation, four…) se déclare dans **Appareils**, onglet **Sans capteur**, avec ses heures habituelles. **Bilan** lui attribue alors une part de la consommation non attribuée, toujours marquée comme une estimation ; le total de la maison ne change pas.
  - Quand une consommation revient souvent aux mêmes heures, **Bilan** la montre et demande si vous connaissez l'équipement. Il ne devine jamais lequel. Une pastille sur **Appareils** la signale depuis tous les écrans, jusqu'à votre réponse.
  - Les bilans passés ne changent que si vous le demandez, après un aperçu. Un capteur ajouté plus tard prend la suite dès sa première mesure.
  - La frise les montre aussi, hachurés : aux heures à venir, la part que la courbe prévue contient déjà ; ensuite, l'estimation du jour, ou rien si la consommation n'y était pas.
  - Pour aujourd'hui ou l'un des six jours suivants, dites qu'un tel équipement ne tournera pas, ou à quelles heures il tournera : **Journée**, onglet **Demandes**, ou un toucher sur son bloc. La consommation prévue suit et le plan est recalculé. Les habitudes ne changent pas.
  - Ce que vous avez annoncé a aussi sa carte dans **À venir**, et figure dans les notifications **Recommandation du jour** et **Planning de la semaine**. Dans **Réglages › Notifications**, **« Lancez X à 14h00 »** peut aussi vous prévenir avant son départ : cette option est désactivée par défaut.
  - Le planning ne choisit pas leurs heures.
  - L'Assistant donne aussi ces estimations, et dit qu'elles ne sont pas mesurées.

- **Nouveau : un type et une icône pour chaque appareil**
  - 23 types de plus : table de cuisson, four, micro-ondes, réfrigérateur, congélateur, cave à vin, télévision, ordinateur, pompe à chaleur, vélo électrique… pour les appareils suivis comme pour ceux sans capteur. Seuls le libellé du type et l'icône changent : capteurs, réglages et plan restent les mêmes.
  - **Appareils** propose des types d'après le nom de vos appareils. Vous les vérifiez, les corrigez et les appliquez ; rien n'est enregistré sans vous. Les appareils dont le nom ne dit rien sont listés dessous, puis depuis un lien dans **Suivis**.
  - La liste des types est rangée par famille et se cherche avec les mots de tous les jours.
  - Dans l'application, l'assistant comprend ces types : *« Combien ont consommé mes télés hier ? »* donne chaque téléviseur et leur total.
  - **Avant de revenir à une version plus ancienne**, restaurez une sauvegarde faite avant le choix de ces types : les anciennes versions ne savent pas les lire.
- **Nouveau : vos panneaux sur le toit**
  - Indiquez l'emplacement et le nombre de panneaux de chaque installation solaire (**Réglages**, **Votre maison**, **Panneaux solaires**) : la maison de **Maintenant** montre vos panneaux, groupés par emplacement, chacun rempli selon sa production, en glissant d'un relevé au suivant. La prévision ne change pas.
  - Choisissez la place de chaque groupe, et l'ordre de ses panneaux, dans le nouvel onglet **Sur le toit** d'une installation solaire. Ses autres réglages, ses capteurs, son nom et son type sont maintenant dans sa carte, dans **Votre maison**.

- **Nouveau : le ciel autour de la maison**
  - Dans **Maintenant**, la lumière sur la maison suit le vrai lever et le vrai coucher du soleil, et le ciel suit le dernier relevé de votre entité météo : nuages, brouillard, pluie, neige et vent. Les quatre valeurs et les panneaux restent lisibles, et rien ne bouge si votre appareil demande moins de mouvement.
  - L'olivier et les plantes bougent avec le vent, qui ride aussi la piscine et emporte des feuilles dès 20 km/h, de plus en plus quand il forcit. C'est le vent du moment de votre entité météo : sans vitesse, rien de tout cela ne bouge.
  - Un double clic sur la maison, ou un double tap sur téléphone, l'affiche en plein écran avec ses quatre mesures. Recommencez pour revenir.
  - La maison animée demande beaucoup moins de travail à l'appareil. S'il reste trop lent, comme certains écrans connectés, ce qui bouge est dessiné moins finement, puis arrêté par étapes, la piscine en dernier.

- **Nouveau : votre piscine devant la maison**
  - Si une filtration est déclarée parmi vos appareils, **Maintenant** montre une piscine devant la maison. Son eau est immobile à l'arrêt, et va plus vite d'une vitesse de la pompe à la suivante. Survolez-la pour lire la puissance et la vitesse, cliquez dessus pour ouvrir la fiche de la filtration. Sans filtration, rien ne change.

- **Des mots plus justes**
  - « Production solaire favorable de 9h à 15h » remplace « plein soleil » : ces heures viennent de la production attendue de vos panneaux, pas de l'état du ciel.
  - Quand un jour coûte plus que sans soleil ni batterie, WattSlot ne dit plus que c'est « grâce » à eux. Il précise si le chiffre est mesuré jusqu'ici, attendu ou définitif, et ne cite la charge de la batterie depuis le réseau que si elle l'explique.
  - L'économie affichée à côté de deux coûts est toujours la différence entre les deux montants que vous lisez, et son pourcentage suit.
  - Un appareil qui vient de s'arrêter est dit ainsi, et non plus « fin à confirmer ». Un cycle plus long que prévu dit de combien.
  - « Aujourd'hui » et « ce mois-ci » remplacent « en cours » dans les tableaux d'un appareil.
  - Les premiers pas disent ce que WattSlot fait vraiment : il conseille quand lancer vos appareils et prévoit ce que fera la batterie. Il ne démarre pas vos appareils, et n'agit sur la batterie que par un script que vous choisissez.
  - **Réglages › Notifications** précise que seules les alertes des ressources sont activées par défaut, et que rien n'est envoyé tant qu'aucun appareil n'est choisi. L'aide du script de batterie cite le bon bouton, et dit que le choix automatique porte sur aujourd'hui ou demain.

- **Corrigé : minuit**
  - Le plan ne disparaît plus pendant une minute au changement de jour, même si le calcul échoue.
  - Un cycle qui passe minuit est suivi jusqu'à sa fin, avec sa durée, son énergie et sa courbe réelles. Les 30 dernières nuits sont mesurées à nouveau.
  - Le lendemain, la frise donne sa vraie fin et ne le dit plus « en cours ».
  - La frise d'un jour passé donne le vrai départ d'un cycle commencé la veille au soir, *22h (la veille) à 2h04*, et toute son énergie. Hier montrait un départ juste après minuit, et les jours plus anciens ne montraient pas du tout la fin du cycle.

- **Corrigé : mesures**
  - Une pause de cinq minutes au plus pendant un cycle n'est plus prise pour un arrêt.
  - Une filtration de piscine lancée à la main est montrée en marche aussitôt, avec chacune de ses vitesses, et non plus terminée. Le texte du plan dit qu'aucune heure de marche n'est prévue, et non plus qu'elle est à l'arrêt toute la journée.
  - La tuile d'une filtration terminée donne le départ de toute la marche, comme sa fiche, et non plus celui de sa dernière vitesse.
  - La courbe d'un cycle en marche ne tombe plus à chaque quart d'heure, et finit sur la puissance du moment. La fiche d'une filtration de piscine montre sa puissance au fil de la journée, une couleur par vitesse ; les quelques watts négatifs d'un capteur au repos comptent pour zéro.
  - La maison ne descend plus à 0 W entre deux relevés d'un compteur. La courbe mesurée de la journée ne finit plus à 0 non plus, quand un compteur avance par gros paquets, au début des heures creuses ou quand la batterie laisse la place au réseau. Le trait plein attend alors le relevé suivant du compteur. Au passage des heures pleines aux heures creuses, et l'inverse, elle n'affiche plus la moitié de la vraie puissance, puis un peu trop.
  - Le sens de la batterie est vérifié avant d'être montré. Après la mise à jour, **≈** ou un tiret peut s'afficher quelques minutes, à sa prochaine charge ou décharge.
  - Une batterie dont le niveau ne bouge presque pas de la journée est dite *stable autour de 11 %*, et non plus au plus haut à une heure qui ne veut rien dire.

- **Corrigé : coûts**
  - Tous les montants suivent une seule règle, sur les écrans, dans l'Assistant et dans les notifications : *0,00 €* seulement quand rien n'a été payé, *< 0,01 €* sous un centime, et un coût inconnu n'est jamais montré comme nul.
  - Le coût du jour est le même partout. L'ancienne interface et l'Assistant gardaient la prévision pour les dernières heures du plan, même une fois mesurées : le coût d'une journée finie pouvait s'écarter de plusieurs centimes. Les attributs `cost_eur` et `grid_import_kwh` de `sensor.wattslot_plan_today` suivent.
  - « Reste de la journée » ne compte plus l'abonnement de la journée entière.
  - Un appareil reporté ou une charge complète de la batterie qui coûte moins d'un centime de plus le dit, au lieu de « sans surcoût ».
  - La comparaison avec hier est la différence entre les deux montants que vous lisez, ou « Même coût qu'hier ».

- **Corrigé : énergies, pourcentages, heures et graphiques**
  - Dans les fenêtres du réseau, du soleil et de la batterie, « Ouvrir sa fiche » ne recouvre plus l'échelle du graphique : le lien est à côté du titre.
  - Au-dessus des courbes du jour, la météo de la tranche horaire en cours ressort en gras, au lieu d'être grisée en attendant son relevé.
  - Sous 1 kWh, une énergie s'écrit avec deux décimales : 0,05 kWh envoyé au réseau se lisait *0,1 kWh*, le double. Dans le tableau de la prévision, un écart de moins de 0,1 kWh se lit *Minime*, et aucun écart *Égal*.
  - Une toute petite énergie se lit *< 0,01 kWh* partout, et non plus *0,00 kWh*. Une part infime ou presque entière se lit *< 1 %* ou *> 99 %* : *100 %* de solaire veut donc dire que rien n'a été acheté.
  - Les notifications, les textes du plan et l'Assistant écrivent les nombres, les pourcentages, les heures et les durées comme les écrans.
  - L'Assistant donne pour la journée la même production solaire que **Bilan**.
  - *« Quelle part ai-je achetée au réseau ? »* reçoit maintenant un pourcentage, celui de **Bilan**, et plus seulement des kWh.
  - *« Et le mois d'avant ? »* part maintenant du mois dont vous parliez, et plus d'aujourd'hui. Une question posée depuis le bilan d'une semaine porte sur cette semaine, et plus sur le mois entier.
  - La comparaison de la première prévision et des mesures couvre toute la journée, de 0h à 24h. Dans l'heure en cours, sa bulle donne les puissances que trace la courbe, puis l'énergie déjà comptée. Un envoi infime n'ajoute plus de graduation négative à l'axe du réseau. Après la dernière mesure, la courbe du jour continue jusqu'à minuit avec la prévision actuelle du plan, en pointillé, et la première prévision est désormais en gris.
  - Dans les chiffres du jour, l'écart avec la première prévision ne semble plus contredire la **Précision constatée**. Il y en a désormais deux : *Écart mesuré*, sur les heures déjà mesurées, et *Écart estimé*, en fin de journée. Touchez un écart mesuré pour lire les deux valeurs comparées.
  - Les graphiques de coût montrent toujours les centimes, ou des montants ronds, avec la devise à sa place habituelle.
  - Un créneau ou une période qui finit à minuit finit à *24h*, et non plus *0h*, et les grands nombres d'heures ont leur séparateur de milliers.
  - **Bilan** explique l'autonomie : elle ne compte que le soleil, en direct ou par la batterie. Quand la batterie a aussi rendu de l'énergie achetée au réseau, une ligne dit combien vient du réseau.
    L'autonomie prévue de demain et des jours suivants ne prend plus cette énergie, encore dans la batterie à minuit, pour du soleil.
  - Au téléphone, la bulle d'un graphique lu en glissant le doigt se ferme dès que vous touchez ailleurs ou faites défiler la page. Elle restait ouverte.
  - Au téléphone, toucher un graphique en bas de page ne fait plus remonter la page.
  - Dans Home Assistant, `sensor.wattslot_plan_today` donne la fin mesurée d'un cycle terminé, et non plus sa fin prévue.
  - Dans Home Assistant, quand il ne reste rien à lancer aujourd'hui, `sensor.wattslot_next_action` annonce le premier départ de la nuit qui vient, comme **Maintenant**, au lieu d'être indisponible. **Si une automatisation lit « indisponible » comme « plus rien aujourd'hui », faites-lui lire `sensor.wattslot_plan_today`** : il vaut alors 0.

- **Corrigé : plan**
  - La consommation prévue suit une nouvelle habitude, comme un chauffage qui commence, en une à deux semaines au lieu de six. Le rythme de la semaine est gardé, et il faut six semaines d'historique.
  - La charge de la batterie depuis le réseau n'est plus comptée dans la consommation prévue de la maison. L'économie estimée baisse un peu en conséquence.
  - Les autres départs proposés pour un appareil ne tombent jamais avant la fin de celui qu'il suit.
  - Un peu d'énergie part au réseau à toute heure de soleil, avec ou sans batterie. La prévision l'apprend de vos mesures des 28 derniers jours, au lieu d'annoncer souvent 0 envoyé au réseau. Les graphiques le dessinent sous zéro dans une couleur à lui, même tout petit.

- **Corrigé : rapidité**
  - Une page ouverte pendant que WattSlot relit votre historique, surtout dans les minutes qui suivent un redémarrage, attend beaucoup moins. Elle pouvait rester plusieurs secondes sur *Lecture en cours…*.

- **Aussi** : la fenêtre *Quoi de neuf ?* n'affiche plus de barre de défilement inutile, et les bibliothèques du serveur sont à jour.

## 1.1.0

### English

**WattSlot 1.1.0 has a completely redesigned interface, richer reports, the habits of each appliance, and an assistant within reach.**

**Nothing to do when updating.** Your settings, your history and your plan are kept, and the optimisation engine is unchanged. WattSlot opens with the new interface; the previous one stays available for a while in **Settings › Display › Interface**, in each browser.

- **New interface**
  - Three screens: **Schedule** (now, the day, the week), **Report** (day, month, year) and **Devices**, on a phone, a tablet or a computer.
  - **Settings** on one page, with a search field. **Data up to date**, at the top of the screen, gives the age of the measurements, the weather and the plan, refreshes the data or computes the plan again.
  - The powers of the home are read again every 10 seconds, with their age; how fresh they are depends on how often your Home Assistant sensors report; an average is marked **≈**. A battery whose power sensor has its sign reversed is recognised from its own meters.
  - The curves of the day are solid up to the last reading, no longer up to the last full hour.
  - **Coming up** gathers what remains today and in the night that follows.
  - A problem that touches the plan is said in full under the house; the others are counted on **Settings** and listed in **Settings › Status**.
  - The current weather follows Home Assistant without waiting for the next calculation.
  - The [guide](https://github.com/jmcruvellier/wattslot/blob/main/docs/classic-screens.md#where-to-find-it-in-the-new-interface) says where each thing has moved.

- **Reports**
  - What a day, a month or a year cost, compared with the same consumption without the sun and the battery, and where the energy came from.
  - Today: the measured hours only, or the estimated end of the day, at your choice. Months and years count measurements only, and mark the day or month in progress.
  - Reports open much faster, above all just after a restart.
  - The forecast against what happened, hour by hour, and how accurate it was. Hours without measurements are counted and shown, never filled in silence.

- **Appliances**
  - A page for each appliance: its last cycle against its usual ones, its cycles day by day, its months, and a log for your notes.
  - Cycles no longer disappear when the history of a sensor is imported again. Days already lost are rebuilt from the hourly energy, and shown as rebuilt: their times are to the hour, without a curve.
  - An appliance whose sensor is unavailable is shown as not measured, no longer as zero.
  - Two loads in a row are told apart when the appliance's habits allow it.

- **Assistant**
  - Open it from any screen; it knows which day or appliance you are looking at.
  - Questions that only ask for figures are answered by WattSlot itself. "And last month?" keeps the appliance and the figure of the question before.
  - Besides Home Assistant, it can use Open WebUI.

- **"It's started"**
  - A double tap no longer confirms the next appliance as well: each confirmation counts for the appliance shown, and for its request only.
  - A message says which start was confirmed, with **Undo**. It can also be undone later, in **My requests**, until the appliance is seen running.
  - A confirmed start stays in sight, told apart from an appliance the measurements show running.

- **Weather**
  - A clear sky is shown as sun or as a clear night from the real sunrise and sunset at your home, no longer from the word of the weather service, which can change late.

- **Fixed**
  - An appliance started early is no longer also shown as planned at its former time.
  - The timeline and its details give the same minute for a start.

- **What's new**
  - A window sums up a new version the first time you open it. To read it again: **Settings › Help and support › What's new**.

**Good to know**

- Weather, forecast accuracy and the carbon footprint of past hours are recorded from this update on: earlier days do not have them.
- Loads told apart can slightly change what is usual for an appliance, and its alerts.
- The first report after the update can take a minute or more, depending on your hardware and the length of your history; the next ones open much faster.
- The previous interface stays available in every 1.1.x version.
- Three-phase homes are still experimental.
- To go back to 1.0.4, restore the backup made by the update: see [the guide](https://github.com/jmcruvellier/wattslot/blob/main/docs/installation.md#going-back-to-the-previous-version). The [known limits](https://github.com/jmcruvellier/wattslot/blob/main/docs/troubleshooting.md#known-limits-of-version-110) are in the guide too.

### Français

**WattSlot 1.1.0 a une interface entièrement repensée, des bilans plus riches, les habitudes de chaque appareil et un assistant à portée de main.**

**Rien à faire à la mise à jour.** Vos réglages, votre historique et votre plan sont conservés, et le moteur d'optimisation reste inchangé. WattSlot s'ouvre avec la nouvelle interface ; l'ancienne reste disponible quelque temps dans **Réglages › Affichage › Interface**, dans chaque navigateur.

- **Nouvelle interface**
  - Trois écrans : **Planning** (maintenant, la journée, la semaine), **Bilan** (jour, mois, année) et **Appareils**, sur téléphone, tablette ou ordinateur.
  - Les **Réglages** sur une page, avec un champ de recherche. **Données à jour**, en haut de l'écran, donne l'âge des mesures, de la météo et du planning, rafraîchit les données ou recalcule le planning.
  - Les puissances de la maison sont relues toutes les 10 secondes, avec leur âge ; leur fraîcheur dépend de la fréquence d'envoi de vos capteurs Home Assistant ; une moyenne est signalée par **≈**. Une batterie dont le capteur de puissance a le signe inversé est reconnue d'après ses propres compteurs.
  - Les courbes du jour sont en trait plein jusqu'au dernier relevé, et non plus jusqu'à la dernière heure pleine.
  - **À venir** rassemble ce qui reste aujourd'hui et dans la nuit qui suit.
  - Un problème qui touche le plan est dit en toutes lettres sous la maison ; les autres sont comptés sur **Réglages** et détaillés dans **Réglages › État**.
  - La météo actuelle suit Home Assistant sans attendre le calcul suivant.
  - Le [guide](https://github.com/jmcruvellier/wattslot/blob/main/docs/fr/classic-screens.md#où-le-trouver-dans-la-nouvelle-interface) dit où chaque chose est passée.

- **Bilans**
  - Ce qu'ont coûté un jour, un mois ou une année, face à la même consommation sans le soleil ni la batterie, et d'où venait l'énergie.
  - Aujourd'hui : les heures mesurées seules, ou la fin de journée estimée, à votre choix. Les mois et les années ne comptent que des mesures, et signalent le jour ou le mois en cours.
  - Les bilans s'ouvrent bien plus vite, surtout juste après un redémarrage.
  - La prévision face à ce qui s'est passé, heure par heure, et sa précision. Les heures sans mesure sont comptées et montrées, jamais comblées sans le dire.

- **Appareils**
  - Une fiche par appareil : son dernier cycle face à ses cycles habituels, ses cycles jour par jour, ses mois, et un carnet pour vos notes.
  - Les cycles ne disparaissent plus quand l'historique d'un capteur est repris. Les journées déjà perdues sont reconstituées d'après l'énergie de chaque heure, et le disent : leurs heures sont à l'heure près, sans courbe.
  - Un appareil dont le capteur est indisponible est dit sans mesure, et non plus à zéro.
  - Deux lessives de suite sont distinguées quand les habitudes de l'appareil le permettent.

- **Assistant**
  - Il s'ouvre depuis tous les écrans et sait quel jour ou quel appareil vous regardez.
  - WattSlot répond lui-même aux questions qui ne demandent que des chiffres. « Et le mois dernier ? » garde l'appareil et le chiffre de la question d'avant.
  - En plus de Home Assistant, il peut utiliser Open WebUI.

- **« C'est lancé »**
  - Un double appui ne confirme plus aussi l'appareil suivant : chaque confirmation vaut pour l'appareil affiché, et pour sa demande seule.
  - Un message dit quel départ a été confirmé, avec **Annuler**. L'annulation reste possible ensuite dans **Mes demandes**, tant que l'appareil n'a pas été vu en marche.
  - Un départ confirmé reste visible, distinct d'un appareil que les mesures montrent en marche.

- **Météo**
  - Un ciel dégagé s'affiche soleil ou nuit claire d'après le vrai lever et le vrai coucher du soleil chez vous, et non plus d'après le mot du service météo, qui peut changer en retard.

- **Corrigé**
  - Un appareil lancé en avance n'est plus aussi montré comme prévu à son ancienne heure.
  - La frise et ses détails donnent la même minute pour un départ.

- **Quoi de neuf ?**
  - Une fenêtre résume une nouvelle version à sa première ouverture. Pour la relire : **Réglages › Aide et soutien › Nouveautés**.

**À savoir**

- Le temps, la précision de la prévision et l'empreinte carbone des heures passées sont gardés à partir de cette mise à jour : les jours d'avant ne les ont pas.
- Les lessives distinguées peuvent changer un peu l'habitude d'un appareil et ses alertes.
- Le premier bilan après la mise à jour peut prendre une minute ou davantage, selon votre matériel et la quantité d'historique ; les suivants s'affichent beaucoup plus rapidement.
- L'ancienne interface reste disponible dans toutes les versions 1.1.x.
- Le triphasé est encore expérimental.
- Pour revenir à la 1.0.4, restaurez la sauvegarde faite par la mise à jour : voir [le guide](https://github.com/jmcruvellier/wattslot/blob/main/docs/fr/installation.md#revenir-à-la-version-précédente). Les [limites connues](https://github.com/jmcruvellier/wattslot/blob/main/docs/fr/troubleshooting.md#limites-connues-de-la-version-110) y sont aussi.

## 1.0.4

| 🎄 ❄️ 🎁 ⛄ 🎄 ❄️ 🎁 ⛄ 🎄 ❄️ 🎁 ⛄ 🎄 |
|:---:|
| 🎅 **Happy holidays to all WattSlot users!** 🎅 |
| Thank you for your trust, your bug reports and your ideas for new features: many of them are in this version. |
| 🎅 **Bonnes fêtes de fin d'année à tous les utilisateurs de WattSlot !** 🎅 |
| Merci pour votre confiance, vos remontées de bugs et vos souhaits d'évolution : beaucoup sont dans cette version. |
| 🎄 ❄️ 🎁 ⛄ 🎄 ❄️ 🎁 ⛄ 🎄 ❄️ 🎁 ⛄ 🎄 |

### English

**WattSlot 1.0.4 takes the weather into account, knows heat pump water heaters, and helps your battery reach its full charge in winter.**

**Nothing to do when updating.** The new settings are optional. One change if "Start X" notifications are on: they now arrive 15 minutes before the planned start, and you can choose another lead time.

- **Weather**
  - Choose a Home Assistant weather entity in **Settings › Calculation and data**: **Today**, **Planning** and the week then show its weather, temperatures and rain, in your units.

- **Heat pump water heater**
  - New **Type** in the water heater's sheet. For a heat pump, WattSlot learns from your measured cycles how long it heats and how much it uses depending on the air temperature, and shows it.
  - The calculation uses it: each possible start has its own energy and duration according to the forecast temperature, and the plan says why that start was chosen.
  - With a sensor of the air it draws, the forecast is corrected to what the sensor would read, for a garage or a cellar for example.
  - For any water heater, a minimum gap between two heatings can be set.

- **Full charge of the battery**
  - When the sun is not enough to reach the full charge in time, WattSlot suggests how to get there, with the cost: no discharge over a range, or a charge from the grid at the cheapest night hours (to be allowed in the battery settings, with its power).
  - **Planning** shows the option on its day, to **Confirm** or **Dismiss**. Once confirmed, it counts everywhere: battery and grid curves, cost, and the following days. You then set it in your battery's app.
  - Experimental: a Home Assistant script can apply the option, after your approval or automatically.
  - Pool filtration is no longer skipped for a full charge that the battery cannot reach that day.

- **Notifications**
  - "Start X at 14:00": choose how long before the start you are notified (up to 2 hours), and how often you are reminded until then.
  - Tomorrow's plan can be sent the evening before, so as not to miss a night start.
  - New notification for the full charge: the option to set, the day before.

- **Assistant**
  - It answers about the weather: today, tonight, tomorrow, the weekend or the next days, with temperatures and hours of rain (with a weather entity).

- **Screens and sensors**
  - An appliance started the day before and still running after midnight shows its whole cycle, with its real start and energy.
  - The details of the timeline give the gap between planned and measured energy for the battery.
  - `sensor.wattslot_home_consumption_forecast_today` gives the same value as the Today screen: measured so far, then forecast.
  - Long lists no longer overflow in the week table and the forms.

### Français

**WattSlot 1.0.4 tient compte de la météo, connaît les chauffe-eau thermodynamiques et aide votre batterie à atteindre sa charge complète en hiver.**

**Rien à faire à la mise à jour.** Les nouveaux réglages sont facultatifs. Un changement si les notifications « Lancez X » sont activées : elles arrivent maintenant 15 minutes avant le départ prévu, et vous pouvez choisir une autre avance.

- **Météo**
  - Choisissez une entité météo de Home Assistant dans **Réglages › Calcul et données** : **Aujourd'hui**, **Planning** et la semaine affichent alors son temps, ses températures et la pluie, dans vos unités.

- **Chauffe-eau thermodynamique**
  - Nouveau **Type** dans la fiche du chauffe-eau. Pour un thermodynamique, WattSlot apprend de vos cycles mesurés sa durée de chauffe et sa consommation selon la température de l'air, et les affiche.
  - Le calcul s'en sert : chaque départ possible a son énergie et sa durée selon la température prévue, et le plan dit pourquoi ce départ a été choisi.
  - Avec une sonde de l'air aspiré, la prévision est recalée sur ce que lirait la sonde, pour un garage ou une cave par exemple.
  - Pour tout chauffe-eau, un écart minimal entre deux chauffes peut être réglé.

- **Charge complète de la batterie**
  - Quand le soleil ne suffit pas pour atteindre la charge complète à temps, WattSlot propose comment y arriver, avec le coût : pas de décharge sur une plage, ou une charge depuis le réseau aux heures de nuit les moins chères (à autoriser dans les réglages de la batterie, avec sa puissance).
  - **Planning** montre l'option le jour concerné, à **Confirmer** ou à **Ignorer**. Une fois confirmée, elle compte partout : courbes de la batterie et du réseau, coût, jours suivants. Vous la réglez ensuite dans l'application de votre batterie.
  - Expérimental : un script de Home Assistant peut appliquer l'option, après votre accord ou automatiquement.
  - La filtration de la piscine n'est plus sautée pour une charge complète que la batterie ne peut pas atteindre ce jour-là.

- **Notifications**
  - « Lancez X à 14h00 » : choisissez combien de temps avant le départ vous êtes prévenu (jusqu'à 2 heures), et à quelle fréquence on vous le rappelle jusque-là.
  - Le plan de demain peut être envoyé la veille au soir, pour ne pas rater un départ de nuit.
  - Nouvelle notification pour la charge complète : l'option à régler, la veille.

- **Assistant**
  - Il répond sur la météo : aujourd'hui, cette nuit, demain, le week-end ou les prochains jours, avec les températures et les heures de pluie (avec une entité météo).

- **Écrans et capteurs**
  - Un appareil lancé la veille et encore en marche après minuit montre son cycle entier, avec son vrai départ et son énergie.
  - Le détail de la frise donne l'écart entre l'énergie prévue et mesurée de la batterie.
  - `sensor.wattslot_home_consumption_forecast_today` donne la même valeur que l'écran Aujourd'hui : mesuré jusqu'ici, puis prévu.
  - Les longues listes ne débordent plus dans le tableau de la semaine et les formulaires.

## 1.0.3

### English

**WattSlot 1.0.3 fixes requests and reminders, and can send its notifications through a Home Assistant script.** Thank you for your reports.

**Nothing to do when updating.**

- **Requests**
  - A request for "that day" is marked as started by the next calculation after its appliance starts, even when it started within the calculation's hour: until now it waited for the following hour.
  - Under **Planning › Today › My requests**, a request marked "Done" before a calculation saw it start no longer disappears: it stays under the day it was closed.

- **Reminders**
  - "Start X now" no longer arrives twice when "Remind me" was asked: a start already announced is not sent again by the reminder.
  - If the appliance is not started and a later calculation moves its start, the reminder is sent again at the new time. It stays on until the appliance is started.

- **Notifications**
  - A Home Assistant script can be chosen as the target, for those who route their notifications through one. WattSlot starts it with the variables `title`, `message` and `kind` (the notification), so that the script picks the recipient. See **Notifications and reminders** in the user guide.

### Français

**WattSlot 1.0.3 corrige les demandes et les rappels, et peut envoyer ses notifications par un script de Home Assistant.** Merci pour vos retours.

**Rien à faire à la mise à jour.**

- **Demandes**
  - Une demande « ce jour-là » est notée lancée par le calcul qui suit le démarrage de son appareil, même parti dans l'heure du calcul : jusqu'ici, elle attendait l'heure suivante.
  - Sous **Planning › Aujourd'hui › Mes demandes**, une demande marquée « Fait » avant qu'un calcul ait vu son lancement ne disparaît plus : elle reste sous le jour où elle a été close.

- **Rappels**
  - « Lancez X maintenant » n'arrive plus en double quand « Me le rappeler » a été demandé : un départ déjà annoncé n'est pas renvoyé par le rappel.
  - Si l'appareil n'est pas lancé et qu'un calcul suivant déplace son départ, le rappel repart à la nouvelle heure. Il reste actif jusqu'au lancement de l'appareil.

- **Notifications**
  - Un script de Home Assistant peut être choisi comme destination, pour qui y centralise ses notifications. WattSlot le lance avec les variables `title`, `message` et `kind` (la notification), pour que le script choisisse le destinataire. Voir **Notifications et rappels** dans le guide.

## 1.0.2

### English

**WattSlot 1.0.2 keeps the start you are about to follow, and can now show the day's plan in Home Assistant.** Thank you for your reports.

**Nothing to do when updating.**

- **Calculation**
  - A start announced for the coming hour is no longer moved, whatever the gain: an appliance announced at 10:00 was moved to 3 pm by the 9:59 calculation, just as it was being started. The same goes for a start passed by less than 30 minutes without the appliance having started. Only a start you choose yourself ("Another time") changes it.
  - An appliance started within 30 minutes of its announced start is recognised at once, without waiting for 30 % of its energy or 15 minutes of running: the plan and the timeline no longer disagree during its first minutes.

- **Sensors in Home Assistant** (experimental)
  - New setting **Publish today's plan**, apart from the consumption forecast: `sensor.wattslot_next_action` (the next appliance to start, with its start, end and reason) and `sensor.wattslot_plan_today` (the cycles left to start, with the list of the day's cycles), for a dashboard card, an automation or a phone widget. Updated after each calculation, every quarter of an hour and right after "It's started".

- **Notifications**
  - `notify` entities are offered and used, through `notify.send_message`: Telegram Bot and other recent integrations create one per chat instead of a service, and needed a notification group in YAML.
  - In the week's plan, a cycle ending after midnight says "0:15 the next day" instead of "24h15".

- **Requests**
  - Under **Planning › Week › My requests**, a request made after the last calculation keeps its date ("not computed yet · on Thursday 17 December").

### Français

**WattSlot 1.0.2 tient le départ que vous vous apprêtez à suivre, et peut maintenant montrer le plan du jour dans Home Assistant.** Merci pour vos retours.

**Rien à faire à la mise à jour.**

- **Calcul**
  - Un départ annoncé dans l'heure qui vient n'est plus déplacé, quel que soit le gain : un appareil annoncé à 10 h était déplacé à 15 h par le calcul de 9 h 59, au moment où on le lançait. De même pour un départ passé depuis moins de 30 minutes sans que l'appareil ait démarré. Seul un départ que vous choisissez vous-même (« Autre heure ») le change.
  - Un appareil lancé à moins de 30 minutes de son départ annoncé est reconnu tout de suite, sans attendre 30 % de son énergie ou 15 minutes de marche : le plan et la frise ne se contredisent plus pendant ses premières minutes.

- **Capteurs dans Home Assistant** (expérimental)
  - Nouveau réglage **Publier le plan du jour**, à part de la prévision de consommation : `sensor.wattslot_next_action` (le prochain appareil à lancer, avec son départ, sa fin et sa raison) et `sensor.wattslot_plan_today` (les cycles restant à lancer, avec la liste des cycles de la journée), pour une carte de tableau de bord, une automatisation ou un widget de téléphone. Mis à jour après chaque calcul, tous les quarts d'heure et juste après « C'est lancé ».

- **Notifications**
  - Les entités `notify` sont proposées et servies, par `notify.send_message` : Telegram Bot et d'autres intégrations récentes en créent une par discussion au lieu d'un service, et demandaient un groupe de notification en YAML.
  - Dans le planning de la semaine, un cycle qui finit après minuit dit « 0h15 le lendemain » au lieu de « 24h15 ».

- **Demandes**
  - Sous **Planning › Semaine › Mes demandes**, une demande faite après le dernier calcul garde sa date (« pas encore calculé · prévu jeudi 17 décembre »).

## 1.0.1

### English

**WattSlot 1.0.1 fixes what the first users of 1.0.0 reported, and computes the plan about five times faster.** Thank you for your reports.

**Nothing to do when updating.** One change to know about: a request with a date now says how to read it. **On that day** (the default, and the meaning of every request made before this version) runs the cycle on the chosen day. **By that day at the latest** lets it run from today, at the best time until that day. Requests made through the voice assistant are filed as "at the latest".

- **Requests**
  - Date **"On that day"** or **"By that day at the latest"**, chosen in the request form.
  - A waiting request (no date, or "at the latest") goes to the day that suits the plan's goal best, as the plan itself would choose: tonight's off-peak hours and tomorrow's Tempo colour now count, and the sun forecast for later days is discounted.
  - A request moved to a later day stays visible: under **Planning › Today › My requests**, in a **Later** list, and under Tomorrow with "asked yesterday".
  - Several dated requests for the same appliance keep the order of their dates instead of all landing on the same day, and a task moved to another day no longer leaves its block in today's plan.

- **Faster calculation**
  - The history read for the plan is kept for the length of a calculation, and the raw readings are read once per day: a full calculation went from about 40 s to 8 s on a real installation.

- **Today and Planning**
  - After "It's started", Next action shows only the next appliance; "Not started yet" moves under "Another time".
  - An appliance whose cycle runs past midnight (water heater started at 10 pm) is drawn correctly on both days of the timeline.
  - The Appliances tile lists two appliances planned at the same time in the order of the timeline.
  - The tooltip of the last hour ends at "24h", like the axes.

- **Setup and problems**
  - When Home Assistant restarts, WattSlot keeps showing the day's plan instead of going back to the first steps.
  - The three-phase step is offered only when sensors name at least two different phases: one sensor named "phase_A" no longer brings it back at every visit.
  - A sensor whose name suggests a cost, kept as energy bought from the grid, is now reported with where to untick it (in WattSlot, under **My home**).
  - "No history in Home Assistant" is reported only when Home Assistant returns no statistics at all, names the sensor with its appliance, and is checked again at start-up and then every day.

- **Look**
  - Error messages and the update banner are plain framed cards; identifiers use the theme's fixed-width font everywhere.
  - In the home graph, categories and search results no longer borrow the colours that have a meaning (sun, battery, consumption).

- Dependencies updated.

### Français

**WattSlot 1.0.1 corrige ce que les premiers utilisateurs de la 1.0.0 ont signalé, et calcule le plan environ cinq fois plus vite.** Merci pour vos retours.

**Rien à faire à la mise à jour.** Un changement à connaître : la date d'une demande dit maintenant comment la lire. **Ce jour-là** (le choix par défaut, et le sens de toutes les demandes faites avant cette version) fait tourner le cycle le jour choisi. **Au plus tard ce jour-là** le laisse tourner dès aujourd'hui, au meilleur moment d'ici ce jour. Les demandes faites par l'assistant vocal sont enregistrées « au plus tard ».

- **Demandes**
  - Date **« Ce jour-là »** ou **« Au plus tard ce jour-là »**, au choix dans le formulaire de demande.
  - Une demande en attente (sans date, ou « au plus tard ») va au jour qui sert le mieux l'objectif du plan, comme le plan lui-même le choisirait : les heures creuses de ce soir et la couleur Tempo de demain comptent désormais, et le soleil prévu pour les jours suivants est décoté.
  - Une demande reportée reste visible : sous **Planning › Aujourd'hui › Mes demandes**, dans une liste **Plus tard**, et sous Demain avec « demandé hier ».
  - Plusieurs demandes datées d'un même appareil gardent l'ordre de leurs dates au lieu de tomber toutes le même jour, et une tâche passée à un autre jour ne laisse plus son bloc dans le plan d'aujourd'hui.

- **Calcul plus rapide**
  - L'historique lu pour le plan est gardé le temps d'un calcul, et les relevés bruts sont lus une fois par journée : un calcul complet est passé d'environ 40 s à 8 s sur une vraie installation.

- **Aujourd'hui et Planning**
  - Après « C'est lancé », Prochaine action ne montre plus que l'appareil suivant ; « Pas encore lancé » passe sous « Autre heure ».
  - Un appareil dont le cycle passe minuit (chauffe-eau lancé à 22 h) est bien dessiné sur les deux jours de la frise.
  - La tuile Appareils range deux appareils prévus à la même heure dans l'ordre de la frise.
  - L'infobulle de la dernière heure finit à « 24h », comme les axes.

- **Mise en route et problèmes**
  - Quand Home Assistant redémarre, WattSlot garde le plan du jour au lieu de revenir aux premiers pas.
  - L'étape « Triphasé » n'est proposée que si des capteurs nomment au moins deux phases différentes : un seul capteur nommé « phase_A » ne la fait plus revenir à chaque visite.
  - Un capteur dont le nom évoque un coût, retenu comme énergie achetée au réseau, est signalé avec l'endroit où le décocher (dans WattSlot, sous **Ma maison**).
  - « Pas d'historique dans Home Assistant » n'est signalé que si Home Assistant ne renvoie aucune statistique, nomme le capteur avec son appareil, et est revérifié au démarrage puis chaque jour.

- **Apparence**
  - Les messages d'erreur et le bandeau de mise à jour sont des cartes simples encadrées ; les identifiants prennent partout la chasse fixe du thème.
  - Dans le graphe de la maison, les catégories et les résultats de recherche n'empruntent plus les couleurs qui ont un sens (soleil, batterie, consommation).

- Dépendances mises à jour.

## 1.0.0

### English

**WattSlot 1.0.0 is the first stable release.** Thank you to everyone who tested the beta: your reports shaped this version. The Today and Planning screens are lighter, an appliance can run several times a day, a request can carry a time limit, and "Next action" lets you say what you did. Three-phase homes, homes with several batteries and the sensors written to Home Assistant remain **experimental**.

**Nothing to do when updating.** One change to know about: the hourly history is now kept **15 months** by default, where it was kept without limit. Older hours are removed from WattSlot during the nightly maintenance; they stay in Home Assistant. You can choose another duration (or no limit) in **Settings › Calculation and data**, or in the options of the Home Assistant app.

- **Next action**
  - **"It's started"** tells WattSlot you started the appliance: the block moves on to the next one, on every device, for the rest of the day. **"Not started yet"** undoes it.
  - **"Remind me"** per appliance, **"Another time"** to pick any start, and a clear message when the announced time has passed or when nothing is left to start.
  - The block says why when there is no appliance to start.

- **Several cycles of the same appliance in a day**
  - Two loads of laundry, two heats of the water heater: ask for the appliance again and choose **Add a cycle**. Each cycle gets its own slot and its rank (*Washing machine #2*) in Next action, the timeline, the agenda, "My requests" and the notifications.
  - **"Starts after the end of"** takes a limit: **at the latest** so many hours after the cycle it follows, so that wet laundry does not wait for the afternoon sun.
  - Two loads started one right after the other are told apart, and "It's started", "Cancel" and a chosen start now apply to one request, not to every cycle of the appliance.

- **Requests**
  - **"Finished before"**: a request can carry a time limit, on the day its cycle runs (dishwasher asked for in the evening, done before noon). If no slot allows it, the cycle is placed as early as possible and the plan says so (asked by a user).
  - A request whose date has passed without the appliance running is planned again each day, instead of staying open and forgotten.
  - An appliance whose cycle is not known yet can no longer be requested: the form explains why and what to do. Settings › App status lists the cycles measured for each appliance.
  - **"Edit"** on a request that has not started; the request form has been laid out again.

- **Today and Planning, lighter**
  - Today: the plan's text is no longer repeated, cards sit two by two on a computer, and a **Consumption** block shows the home's expected and measured consumption.
  - Planning: three tiles with figures (battery at midnight, expected sun, appliances) open their details; the agenda takes one line per event; "My requests" are listed under each day; the Week view has been redone.
  - "The day" shows what the battery really did for the hours already measured.
  - **Appliance timeline** redrawn: measured as a solid pill, planned as a bracket, an icon and a status line for each appliance, links between cycles that follow each other, the sun and off-peak hours behind. Clicking an hour gives planned and measured for every line.
  - **Hours written the same way everywhere**, on 24 hours in every language, in the interface, the plan's texts and the notifications.
  - Top bar: "Calculate" and "Refresh" are spelled out.

- **Curves**
  - A **Consumption** block (estimated and measured), state of charge per phase and per battery, and "Day" lines that say their estimate is the day's first forecast.
  - The Sun card also shows what was expected at this hour.

- **Three-phase homes and several batteries (experimental)**
  - The app says why a plan is not calculated per phase, and the texts of the battery sheet cover special installations.
  - The measured activity of each battery under the line that brings them together in the timeline.
  - App status flags a home that produces solar power with no export sensor: without it, the plan underestimates the available sun.
  - On the day of installation, the hours before the first reading are read from Home Assistant's history instead of counting as zero.
  - Three-phase support has been checked on simulated homes and is only starting to run on real ones: please tell us how it goes in yours.

- **Sensors in Home Assistant (experimental, off by default)**
  - WattSlot can write its **home consumption forecast** to three Home Assistant sensors (rest of today, today, tomorrow), for your dashboards, automations or another integration. Switch it on in Settings › Calculation and data.

- **Assistant**
  - New questions over a **week or a month**: energy and cycles of a period.
  - The assistant no longer says WattSlot started an appliance when it only saw it start, and speaks of the planned battery in the conditional.
  - Open WebUI: a refusal gives its real reason; the guide covers Open WebUI, its skill and its knowledge base.

- **A steadier plan**
  - A long cycle still running is recognised by its pace, and is no longer planned again as if it had not started.
  - A start you chose comes before a cycle that follows another one; a cycle the calculation can no longer place is no longer kept on screen, and Today flags a requested appliance that could not be placed.
  - Blocks of a finished cycle stay in the plan after "Done"; the planned slot of a started cycle stays the one that was announced.
  - Pool filtration: a season set to 0 hours places no hour, even to absorb a solar surplus.

- **Storage and maintenance**
  - Hourly history bounded to 15 months by default, with an adjustable duration; a longer duration brings the hours back from Home Assistant.
  - The time of the nightly maintenance and the refresh of measurements between two calculations can be set in Settings › Calculation and data.
  - The purge works in small batches and gives memory back; far fewer disk writes for the home graph (one a day instead of one an hour).
  - The anonymised report details supply, phases, notifications and numbered cycles.

- **Home Assistant app**
  - The app is no longer marked as experimental in Home Assistant, and a new **hour_days** option sets how long the hourly history is kept.

- **Under the hood**
  - Dependencies updated (React Flow 13, Python and npm packages, GitHub Actions), including a fix for a security alert in a build tool.

### Français

**WattSlot 1.0.0 est la première version stable.** Merci à toutes celles et ceux qui ont essayé la bêta : vos retours ont façonné cette version. Les écrans Aujourd'hui et Planning sont allégés, un appareil peut tourner plusieurs fois par jour, une demande peut porter une heure limite, et « Prochaine action » vous laisse dire ce que vous avez fait. Les maisons en triphasé, les maisons à plusieurs batteries et les capteurs écrits dans Home Assistant restent **expérimentaux**.

**Rien à faire à la mise à jour.** Un changement à connaître : l'historique par heure est maintenant gardé **15 mois** par défaut, alors qu'il l'était sans limite. Les heures plus anciennes sont retirées de WattSlot pendant la maintenance de la nuit ; elles restent dans Home Assistant. Vous pouvez choisir une autre durée (ou aucune limite) dans **Réglages › Calcul et données**, ou dans les options de l'application Home Assistant.

- **Prochaine action**
  - **« C'est lancé »** dit à WattSlot que vous avez lancé l'appareil : le bloc passe au suivant, sur tous vos écrans, pour le reste de la journée. **« Pas encore lancé »** l'annule.
  - **« Me le rappeler »** par appareil, **« Autre heure »** pour choisir n'importe quel départ, et un message clair quand l'heure annoncée est passée ou quand il ne reste rien à lancer.
  - Le bloc dit pourquoi quand aucun appareil n'est à lancer.

- **Plusieurs cycles du même appareil dans la journée**
  - Deux lessives, deux chauffes du chauffe-eau : demandez de nouveau l'appareil et choisissez **Ajouter un cycle**. Chaque cycle a son créneau et son rang (*Lave-linge #2*) dans Prochaine action, la frise, l'agenda, « Mes demandes » et les notifications.
  - **« Démarre après la fin de »** accepte une limite : **au plus tard** tant d'heures après le cycle suivi, pour que le linge mouillé n'attende pas le soleil de l'après-midi.
  - Deux charges lancées l'une derrière l'autre sont distinguées, et « C'est lancé », « Annuler » et un départ choisi valent maintenant pour une demande, plus pour tous les cycles de l'appareil.

- **Demandes**
  - **« Terminé avant »** : une demande peut porter une heure limite, le jour où son cycle tourne (lave-vaisselle demandé le soir, terminé avant midi). Si aucun créneau ne le permet, le cycle est placé au plus tôt et le plan le dit (demandé par un utilisateur).
  - Une demande dont la date est passée sans que l'appareil ait tourné est replanifiée chaque jour, au lieu de rester ouverte et oubliée.
  - Un appareil dont le cycle n'est pas encore connu ne peut plus être demandé : le formulaire dit pourquoi et quoi faire. Réglages › État de l'application liste les cycles mesurés de chaque appareil.
  - **« Modifier »** sur une demande pas encore lancée ; le formulaire de demande a été remis en page.

- **Aujourd'hui et Planning, allégés**
  - Aujourd'hui : le texte du plan n'est plus répété, les cartes se rangent deux par deux sur ordinateur, et un bloc **Consommation** montre la consommation prévue et mesurée de la maison.
  - Planning : trois tuiles chiffrées (batterie à minuit, soleil prévu, appareils) ouvrent leur détail ; l'agenda tient en une ligne par événement ; « Mes demandes » sont rangées sous chaque jour ; la vue Semaine a été refaite.
  - « La journée » montre ce que la batterie a vraiment fait pour les heures déjà mesurées.
  - **Frise des équipements** redessinée : le mesuré en pilule pleine, le prévu en crochet, une icône et une ligne d'état par équipement, des liaisons entre les cycles qui se suivent, le soleil et les heures creuses en fond. Le clic sur une heure donne le prévu et le mesuré de toutes les lignes.
  - **Les heures s'écrivent partout de la même façon**, sur 24 heures dans toutes les langues, dans l'interface, les textes du plan et les notifications.
  - Barre du haut : « Calculer » et « Rafraîchir » en toutes lettres.

- **Courbes**
  - Un bloc **Consommation** (estimé et mesuré), le niveau de charge par phase et par batterie, et des lignes « Journée » qui disent que leur estimé est la première prévision du jour.
  - La carte Soleil dit aussi le prévu à cette heure.

- **Maisons en triphasé et plusieurs batteries (expérimental)**
  - L'application dit pourquoi un plan n'est pas calculé par phase, et les textes de la feuille Batterie couvrent les installations particulières.
  - Le mesuré de chaque batterie sous la ligne qui les réunit dans la frise.
  - L'état de l'application signale une maison qui produit du solaire sans capteur d'injection : sans lui, le plan sous-estime le soleil disponible.
  - Le jour de l'installation, les heures d'avant le premier relevé sont lues dans l'historique de Home Assistant au lieu de compter pour zéro.
  - Le triphasé a été vérifié sur des maisons simulées et commence seulement à tourner sur de vraies installations : dites-nous ce que ça donne chez vous.

- **Capteurs dans Home Assistant (expérimental, désactivé par défaut)**
  - WattSlot peut écrire sa **prévision de consommation de la maison** dans trois capteurs de Home Assistant (reste de la journée, aujourd'hui, demain), pour vos tableaux de bord, vos automatisations ou une autre intégration. À activer dans Réglages › Calcul et données.

- **Assistant**
  - Nouvelles questions sur **une semaine ou un mois** : énergie et cycles d'une période.
  - L'assistant ne dit plus que WattSlot a lancé un appareil quand il a seulement constaté son démarrage, et parle de la batterie du plan au conditionnel.
  - Open WebUI : un refus donne sa vraie raison ; le guide couvre Open WebUI, son skill et sa base de connaissances.

- **Un plan plus stable**
  - Un cycle long encore en cours est reconnu à son rythme, et n'est plus replanifié comme s'il n'avait pas démarré.
  - Un départ que vous avez choisi passe avant un cycle qui en suit un autre ; un cycle que le calcul ne peut plus placer n'est plus gardé à l'écran, et Aujourd'hui signale un appareil demandé qui n'a pas pu être placé.
  - Les blocs d'un cycle terminé restent dans le plan après « Fait » ; le créneau prévu d'un cycle lancé reste celui qui était annoncé.
  - Filtration de piscine : une saison réglée sur 0 heure ne place aucune heure, même pour absorber un surplus solaire.

- **Stockage et maintenance**
  - Historique par heure borné à 15 mois par défaut, avec une durée réglable ; une durée plus longue reprend les heures depuis Home Assistant.
  - L'heure de la maintenance de la nuit et la relecture des mesures entre deux calculs se règlent dans Réglages › Calcul et données.
  - La purge travaille par petits lots et rend la mémoire ; beaucoup moins d'écritures sur le disque pour le graphe de la maison (une par jour au lieu d'une par heure).
  - Le rapport anonymisé détaille l'alimentation, les phases, les notifications et les cycles numérotés.

- **Application Home Assistant**
  - L'application n'est plus marquée expérimentale dans Home Assistant, et une nouvelle option **hour_days** règle la durée de l'historique par heure.

- **Sous le capot**
  - Dépendances mises à jour (React Flow 13, paquets Python et npm, GitHub Actions), dont le correctif d'une alerte de sécurité dans un outil de construction.

## 0.9.9

### English

**This is the last beta before the stable release. Testers wanted: if your home is three-phase, has several batteries, or both, please try this version and tell me how it goes (a GitHub issue, even to say "it works"). These two new features have only been checked on simulated homes so far.**

This release brings the two biggest new features of the beta: three-phase homes and homes with several batteries. The plan also looks further ahead (a detailed view of each of the next six days, cycles that run past midnight), changes its mind less often, and sends far fewer notifications. **Nothing to do when updating:** a home stays single-phase until you say otherwise.

- **Three-phase homes (new, testers wanted)**
  - **"My grid connection"** in My home: say whether your home is single-phase or three-phase, and whether your meter adds the three phases together. In three-phase, each appliance, battery and solar installation has its phase (1, 2, 3, or all three for a three-phase device).
  - **Power limit on each phase**: when the subscribed power is set, each phase gets a third of it, and the plan avoids running too many appliances together on the same phase. An appliance that goes over the limit on its own is still planned, with a warning.
  - **Meters for each phase**: the grid sheet accepts an import and an export sensor per phase. The plan then knows the usual consumption of each phase and counts it in the limit.
  - **A battery on one phase** only charges on the surplus of that phase and only covers what that phase draws, unless it follows a three-phase meter (an option on the battery).
  - **Cost counted phase by phase** when your meter does not add the phases together: what you export on one phase no longer offsets what you import on another.
  - **On screen**: a "By phase" card in Planning (planned and measured so far), and one battery line per phase in the timeline.
  - **Detection**: phases are read from the names in Home Assistant (`l1`, `phase 2`, `phase a`…), and per-phase meters are suggested. A home that is already saved is not changed: "My grid connection" only tells you it looks three-phase.
  - **Getting started** asks for your supply, with a new optional "Three-phase" step.

- **Several batteries (new, testers wanted)**
  - **Settings for each battery**: powers, reserve and its time ranges, active range and full charge can be set per battery instead of for the whole home.
  - **State of charge of each battery** on Today and in Planning. The home's state of charge is now their average weighted by capacity, where it used to be the reading of a single battery.
  - Charge and discharge meters of all batteries are added up in the day's measurements.
  - The assistant knows each battery, its reserve, and the phases of the home.

- **Planning over several days**
  - **D+2 to D+6 tabs** between Tomorrow and Week, in Planning and Curves: each day of the horizon has its detailed view, and each day of the Week view opens it.
  - **Start time editable for tomorrow and the following days**, from the timeline: pick a start suggested by the plan or any time you like (a water heater planned from 3 to 6, moved to 1).
  - **Cycles that run past midnight**: a 3-hour water heater asked for at 9 pm can now run from 10 pm to 1 am in off-peak hours instead of starting at once. This applies when tomorrow's prices are known.

- **A steadier plan**
  - An announced start time is only changed for a real gain, not for a few cents from one hourly calculation to the next.
  - A recommendation you did not follow is no longer taken as started: with no activity 30 minutes after the announced start, the appliance is planned again (appliances with a meter).
  - A start is never placed before the moment of the calculation, which could leave an appliance unplanned for the rest of the day.
  - An appliance that has run stays in the day's plan and curves after you mark it "Done".
  - Asking again for an appliance that has already started (the water heater for tomorrow while tonight's is running) opens a new request instead of changing the first one.
  - A calculation cut by a lost connection to Home Assistant is tried again 1 and then 5 minutes later, instead of an hour later.
  - The plan stays readable while a calculation is running.

- **Forecasts and curves**
  - **Forecast quality**: a badge on "Plan indicators" (Reliable, Average, Uncertain) opens the details: comparable days behind your usual consumption, source of the solar forecast, how far ahead the weather is, cycles without a profile.
  - Curve legends show planned as a dashed line and measured as a solid line, like the curves.
  - The Sun tile no longer shows a forecast total below what has already been produced.
  - A cycle running at night is no longer explained by "solar surplus".
  - The Yesterday view shows the cycles of the day before again.

- **Notifications**
  - The recommendation is now sent **only when the plan changes** by default, instead of at each calculation. Settings you have already saved keep their rhythm.
  - "No appliance to start" is sent once, not every hour (reported by a user).
  - A detail that changes in the text no longer sends the recommendation again, and "Start … now" arrives at the right moment.

- **Energy dashboard statistics**
  - Homes whose Energy dashboard uses statistics from an integration (`linky:…`) instead of entities are now followed (reported by a user): live readings are no longer refused for the whole home, and the hours of these statistics are read from Home Assistant every quarter of an hour.
  - App status says when such a statistic has had no new hour for two days.

- **Getting started**
  - Tempo and EJP can be set up on the spot: the sensors of today's and tomorrow's announced day are picked from a list, suggested by WattSlot.

- **Resources**
  - **Far fewer disk writes** during the nightly maintenance (41 MB instead of 589 MB in our measurement), which spares SD cards and SSDs.
  - A new **"Disk writes"** line in App status, with its curve (Linux only).
  - **Memory**: unused database connections are closed and free memory is given back to the system after each calculation. The problem report now details memory use.
  - A **calculation log** keeps, for seven days, what each calculation decided for each appliance (kept, moved, started). It is attached to the anonymised problem report.

- **Interface**
  - Phone menu: "My home" fits on one line, and long labels no longer spill over in German, Spanish and Italian.
  - Status badges have the same size and style on every page.
  - A detected appliance takes the name of its device in Home Assistant rather than the name of its meter.

- **Under the hood**
  - Dependencies updated (Python 3.12.16, Node 22.23.4, Vite…).

### Français

**Cette version est la dernière bêta avant la version stable. Appel aux testeurs : si votre maison est en triphasé, a plusieurs batteries, ou les deux, essayez cette version et dites-moi ce que ça donne (une issue GitHub, même pour dire « ça marche »). Ces deux nouveautés n'ont été vérifiées jusqu'ici que sur des maisons simulées.**

Cette version apporte les deux plus grosses nouveautés de la bêta : les maisons en triphasé et les maisons à plusieurs batteries. Le plan voit aussi plus loin (une vue détaillée de chacun des six jours suivants, des cycles qui passent minuit), change moins souvent d'avis et envoie beaucoup moins de notifications. **Rien à faire à la mise à jour :** une maison reste en monophasé tant que vous ne dites pas autre chose.

- **Maisons en triphasé (nouveau, testeurs recherchés)**
  - **« Mon raccordement »** dans Ma maison : indiquez si votre maison est en monophasé ou en triphasé, et si votre compteur additionne les trois phases. En triphasé, chaque appareil, batterie et installation solaire a sa phase (1, 2, 3, ou les trois pour un appareil triphasé).
  - **Limite de puissance de chaque phase** : quand la puissance souscrite est réglée, chaque phase en reçoit un tiers, et le plan évite de faire tourner trop d'appareils ensemble sur la même phase. Un appareil qui dépasse à lui seul reste planifié, avec un avertissement.
  - **Compteurs par phase** : la fiche du réseau accepte un capteur de soutirage et un capteur d'injection par phase. Le plan connaît alors la consommation habituelle de chaque phase et la compte dans la limite.
  - **Une batterie branchée sur une phase** ne charge que sur le surplus de cette phase et ne couvre que ce que cette phase soutire, sauf si elle suit un compteur triphasé (option de la batterie).
  - **Coût compté phase par phase** quand votre compteur n'additionne pas les phases : ce que vous injectez sur une phase ne compense plus ce que vous soutirez sur une autre.
  - **À l'écran** : une carte « Par phase » dans le Planning (prévu et mesuré jusqu'ici), et une ligne de batterie par phase dans la frise.
  - **Détection** : les phases sont lues dans les noms de Home Assistant (`l1`, `phase 2`, `phase a`…), et les compteurs par phase sont proposés. Une maison déjà enregistrée n'est pas modifiée : « Mon raccordement » signale seulement qu'elle semble en triphasé.
  - **Les premiers pas** demandent votre alimentation, et la mise en route gagne une étape facultative « Triphasé ».

- **Plusieurs batteries (nouveau, testeurs recherchés)**
  - **Réglages propres à chaque batterie** : puissances, réserve et ses plages horaires, plage active et charge complète se règlent par batterie, à la place de ceux de la maison.
  - **État de charge de chaque batterie** dans Aujourd'hui et dans le Planning. L'état de charge de la maison est maintenant leur moyenne pondérée par la capacité, et non plus le relevé d'une seule batterie.
  - Les compteurs de charge et de décharge de toutes les batteries sont additionnés dans les mesures du jour.
  - L'assistant connaît chaque batterie, sa réserve, et les phases de la maison.

- **Planning sur plusieurs jours**
  - **Onglets J+2 à J+6** entre Demain et Semaine, dans le Planning et les Courbes : chaque jour de l'horizon a sa vue détaillée, et chaque jour de la vue Semaine l'ouvre.
  - **Départ modifiable pour demain et les jours suivants**, depuis la frise : choisissez un départ proposé par le plan ou une heure libre (un chauffe-eau prévu de 3 h à 6 h, avancé à 1 h).
  - **Cycles qui passent minuit** : un chauffe-eau de 3 h demandé à 21 h peut maintenant tourner de 22 h à 1 h en heures creuses, au lieu de démarrer tout de suite. Cela vaut quand les prix du lendemain sont connus.

- **Un plan plus stable**
  - Une heure de départ annoncée n'est changée que pour un vrai gain, plus pour quelques centimes d'un calcul horaire à l'autre.
  - Une recommandation que vous n'avez pas suivie n'est plus tenue pour lancée : sans activité 30 minutes après le départ annoncé, l'appareil est replanifié (appareils avec un compteur).
  - Un départ n'est jamais placé avant l'instant du calcul, ce qui pouvait laisser un appareil sans créneau pour le reste de la journée.
  - Un appareil qui a tourné reste dans le plan et les courbes du jour après avoir été déclaré « Fait ».
  - Redemander un appareil déjà lancé (le chauffe-eau pour demain alors que celui de la nuit tourne) ouvre une nouvelle demande au lieu de modifier la première.
  - Un calcul coupé par une perte de connexion à Home Assistant est refait 1 puis 5 minutes plus tard, au lieu d'une heure plus tard.
  - Le plan reste lisible pendant un calcul.

- **Prévisions et courbes**
  - **Qualité des prévisions** : une pastille sur « Indicateurs du plan » (Fiable, Moyenne, Incertaine) ouvre le détail : jours comparables derrière votre consommation habituelle, source de la prévision solaire, jours d'avance de la météo, cycles sans profil.
  - Les légendes des courbes montrent le prévu en pointillés et le mesuré en trait plein, comme les courbes.
  - La tuile Soleil n'affiche plus un total prévu inférieur à ce qui est déjà produit.
  - Un cycle qui tourne la nuit n'est plus justifié par le « surplus solaire ».
  - La vue Hier montre de nouveau les cycles de la veille.

- **Notifications**
  - La recommandation part désormais **seulement quand le plan change** par défaut, et non plus à chaque calcul. Les réglages déjà enregistrés gardent leur rythme.
  - « Aucun appareil à lancer » part une fois, et non toutes les heures (signalé par un utilisateur).
  - Un détail qui change dans le texte ne renvoie plus la recommandation, et « Lancez … maintenant » arrive au bon moment.

- **Statistiques du tableau Énergie**
  - Les maisons dont le tableau Énergie utilise les statistiques d'une intégration (`linky:…`) à la place d'entités sont maintenant suivies (signalé par un utilisateur) : les relevés en direct ne sont plus refusés pour toute la maison, et les heures de ces statistiques sont relues dans Home Assistant tous les quarts d'heure.
  - L'état de l'application signale une telle statistique restée deux jours sans nouvelle heure.

- **Premiers pas**
  - Tempo et l'EJP se règlent sur place : les capteurs du jour annoncé et du lendemain se choisissent dans une liste, proposés par WattSlot.

- **Ressources**
  - **Beaucoup moins d'écritures sur disque** pendant la maintenance de la nuit (41 Mo au lieu de 589 Mo dans notre mesure), ce qui ménage les cartes SD et les SSD.
  - Une nouvelle ligne **« Écritures sur disque »** dans État de l'application, avec sa courbe (Linux seulement).
  - **Mémoire** : les connexions à la base inutilisées sont fermées et la mémoire libre est rendue au système après chaque calcul. Le rapport de signalement détaille maintenant l'usage de la mémoire.
  - Un **journal des calculs** garde, pendant sept jours, ce que chaque calcul a décidé pour chaque appareil (gardé, déplacé, lancé). Il est joint au rapport de signalement anonymisé.

- **Interface**
  - Menu sur téléphone : « Ma maison » tient sur une ligne, et les libellés longs ne débordent plus en allemand, espagnol et italien.
  - Les pastilles d'état ont la même taille et le même style sur toutes les pages.
  - Un appareil détecté prend le nom de son appareil dans Home Assistant plutôt que celui de son compteur.

- **Sous le capot**
  - Dépendances à jour (Python 3.12.16, Node 22.23.4, Vite…).

## 0.9.8

### English

This release brings more flexible electricity contracts: prices read from Home Assistant, ranges limited to some days or months, public holidays counted as Sundays, the EJP contract, and a preview of your prices hour by hour as you type. WattSlot also now watches its own resources (processor, memory, disk) and warns you before the disk fills up. **Nothing to do when updating.**

- **Electricity contracts**
  - **Prices read from Home Assistant** (requested by a user): the base price, each range and each kind of day can follow a Home Assistant entity instead of a typed price. The typed price is used when the entity is unavailable.
  - **Days and months of a range**: each range can be limited to some days of the week and some months, directly in the editor. This covers contracts such as "weekends + Wednesdays + public holidays at a lower price".
  - **Public holidays counted as a Sunday**: a new option, with your country taken from Home Assistant and a region to choose if needed (Alsace-Moselle, overseas departments…).
  - **"Announced day" (Tempo, EJP…)** replaces "Colour of the day (Tempo)": each kind of day can also recognise other states of the sensor (`on`, `Pointe mobile`…), in an "also recognised" field.
  - **EJP template**, ready to use from the home page, the Templates page and the editor ("Start from a template: Tempo / EJP").
  - **Price preview**: under the tariff, a grid shows the price of each hour for the next seven days (public holidays marked), or for each kind of announced day. It updates as you type, before saving.
  - The "My contract" summary no longer shows a range limited to some days as daily off-peak hours.

- **Resources (new)**
  - A **Resources** section in App status shows the processor, memory, disk space used and the size of the app's data. Each line opens on a 24-hour curve with its alert threshold.
  - **Alerts** when the disk is nearly full (less than 20 % free, with at least 2 GB and at most 20 GB), when there is not enough room left for a backup, when memory stays high for 15 minutes, or when a plan calculation takes more than 10 minutes. They show in the status badge, the report and the assistant.
  - A new **"Resources"** notification, on by default, sends each alert once a day while it lasts (Settings → Notifications → Messages).
  - Measurements are kept in the database: the curves survive a restart, and the problem report includes hourly summaries of the last 7 days.

- **Plan of a running cycle**
  - An appliance whose programme pauses (a washing machine below 15 W for a few minutes) is no longer seen as finished: its planned block keeps the length of the cycle.
  - The block of a cycle that has started is realigned on its real start at each calculation, and grows if the cycle runs longer than planned.
  - An appliance that must start after another one (a dryer after the washing machine) is moved when the first one runs late, instead of staying on its old slot.

- **Settings**
  - Number fields can now be cleared and typed again (requested by a user): no more "0" or "1" coming back while typing, and a decimal comma ("3,6") is understood in every browser, including the Home Assistant app.

### Français

Cette version apporte des contrats d'électricité plus souples : prix lus dans Home Assistant, plages limitées à certains jours ou mois, jours fériés comptés comme un dimanche, contrat EJP, et un aperçu de vos prix heure par heure pendant la saisie. WattSlot surveille aussi ses propres ressources (processeur, mémoire, disque) et vous prévient avant que le disque soit plein. **Rien à faire à la mise à jour.**

- **Contrats d'électricité**
  - **Prix lus dans Home Assistant** (demandé par un utilisateur) : le prix de base, chaque plage et chaque sorte de jour peuvent suivre une entité de Home Assistant au lieu d'un prix saisi. Le prix saisi sert quand l'entité est indisponible.
  - **Jours et mois d'une plage** : chaque plage peut se limiter à certains jours de la semaine et à certains mois, directement dans l'éditeur. Cela couvre les contrats du type « week-end + mercredi + jours fériés à prix réduit ».
  - **Jours fériés comptés comme un dimanche** : une nouvelle option, avec le pays de Home Assistant et une région à choisir au besoin (Alsace-Moselle, DOM…).
  - **« Jour annoncé » (Tempo, EJP…)** remplace « Couleur du jour (Tempo) » : chaque sorte de jour peut aussi reconnaître d'autres états du capteur (`on`, `Pointe mobile`…), dans un champ « aussi reconnu ».
  - **Modèle EJP**, prêt à l'emploi depuis l'accueil, la page Modèles et l'éditeur (« Partir d'un modèle : Tempo / EJP »).
  - **Aperçu des prix** : sous le tarif, une grille montre le prix de chaque heure sur les sept prochains jours (jours fériés signalés), ou pour chaque sorte de jour annoncé. Elle suit la saisie, avant l'enregistrement.
  - Le résumé « Mon contrat » ne présente plus une plage limitée à certains jours comme des heures creuses quotidiennes.

- **Ressources (nouveau)**
  - Une section **Ressources** dans État de l'application montre le processeur, la mémoire, l'espace disque occupé et la taille des données de l'application. Chaque ligne s'ouvre sur une courbe de 24 h avec son seuil d'alerte.
  - **Alertes** quand le disque est presque plein (moins de 20 % libres, avec au moins 2 Go et au plus 20 Go), quand il ne reste plus la place d'une sauvegarde, quand la mémoire reste élevée pendant 15 minutes, ou quand un calcul du plan dure plus de 10 minutes. Elles apparaissent dans la pastille, le rapport et l'assistant.
  - Une nouvelle notification **« Ressources »**, activée par défaut, envoie chaque alerte une fois par jour tant qu'elle dure (Réglages → Notifications → Messages).
  - Les mesures sont gardées en base : les courbes survivent à un redémarrage, et le rapport de signalement comprend les résumés horaires des 7 derniers jours.

- **Plan d'un cycle lancé**
  - Un équipement dont le programme marque des pauses (un lave-linge sous 15 W pendant quelques minutes) n'est plus vu comme fini : son bloc prévu garde la durée du cycle.
  - Le bloc d'un cycle lancé est recalé sur son démarrage réel à chaque calcul, et s'allonge si le cycle dure plus longtemps que prévu.
  - Un équipement qui doit démarrer après un autre (un sèche-linge après le lave-linge) est replacé quand le premier déborde, au lieu de rester sur son ancien créneau.

- **Réglages**
  - Les champs numériques peuvent désormais être effacés et retapés (demandé par un utilisateur) : plus de « 0 » ou « 1 » qui revient pendant la frappe, et la virgule décimale (« 3,6 ») est comprise dans tous les navigateurs, y compris l'application Home Assistant.

## 0.9.7

### English

This release fixes a security issue in the standalone Docker mode, reported privately by a contributor, and makes WattSlot sturdier: the plan is always calculated, no more gaps in the data after a restart, and no more occasional errors on busy installations. **As a Home Assistant app, there is nothing to do.** In standalone mode, read the first section before updating.

- **Security (standalone Docker mode)**
  - WattSlot now only answers when opened by an IP address, a name without a dot (`http://nas:8100`) or a local name (`.local`, `.lan`, `.home.arpa`, `.internal`). **Behind a reverse proxy or with your own domain name, add it to the new `WATTSLOT_ALLOWED_HOSTS` variable**, otherwise WattSlot refuses the request; the log says which name to add.
  - Changes sent by another web page are refused.
  - Chatting with Home Assistant's conversation agents from the Assistant screen is now off by default, because Assist can control your devices and standalone mode has no login. Set `WATTSLOT_HOME_ASSISTANT_CHAT=true` to turn it back on. Open WebUI models stay available.
  - WattSlot now runs as its own user (`wattslot`, 1000) instead of root. At the first start after the update, it hands its data volume over to that user, once (a few seconds). With a host folder instead of a named volume, its owner becomes 1000: set `WATTSLOT_UID` and `WATTSLOT_GID` to keep your own user. A token file (`HA_TOKEN_FILE`) must be readable by that user. `WATTSLOT_RUN_AS_ROOT=true` keeps the old behaviour.
  - The saved Open WebUI key is no longer sent when the address is changed to another server: you type it again (this also applies to the app).

- **A plan that is always calculated**
  - A battery floor that rises during the day (for example 50 % in the evening) no longer prevents the plan from being calculated.
  - A minimum duration that no longer fits in the day (a first calculation late in the evening) gives a warning instead of no plan.
  - Negative electricity prices, or a resale price above the purchase price, no longer break the plan.
  - When the calculation runs out of time without a solution, the previous plan stays in place instead of a meaningless one.

- **Reliable data**
  - No more hours at 0 kWh followed by a spike after a restart or a Home Assistant outage: WattSlot waits for the history to be filled before adding things up.
  - The last increment of a meter, at the end of an appliance's cycle, is counted within a minute instead of possibly hours later.
  - Occasional errors on busy installations ("not enough values to unpack" in the log, a missed hourly calculation) are gone: each part of the app now has its own connection to the database.
  - Data is written to disk on shutdown even when Home Assistant does not answer, and a database update interrupted by a power cut no longer prevents the next start.
  - With a long retention of raw readings (up to 30 days), reading and cleaning old days no longer conflict.

- **Times at the home's time**
  - "Remind me" reminders now arrive at the home's time, not two hours late in summer.
  - The interface shows every time at the home's time, even when you open it from abroad.

- **Interface**
  - An error message in the title bar disappears after the next success, and a missed refresh of Today keeps the view on screen with a short notice.
  - "14h60" is gone, and numbers follow the language of the interface.
  - Starting a new conversation in the Assistant while an answer is on its way no longer brings that answer back.

- **Installation**
  - On a virtual machine whose processor type hides some instructions (Proxmox with the `kvm64` type), the log now explains what to change instead of showing a Python error. See the new troubleshooting section.

- **Under the hood**
  - Dependencies updated (Python 3.12.15, Node 22.23.3, React, FastAPI…), and the build workflows hardened.

### Français

Cette version corrige un problème de sécurité du mode Docker autonome, signalé en privé par un contributeur, et rend WattSlot plus solide : le plan est toujours calculé, plus de trou dans les données après un redémarrage, et plus d'erreur occasionnelle sur les installations chargées. **Comme application de Home Assistant, il n'y a rien à faire.** En mode autonome, lisez la première rubrique avant de mettre à jour.

- **Sécurité (mode Docker autonome)**
  - WattSlot ne répond plus qu'ouvert par une adresse IP, un nom sans point (`http://nas:8100`) ou un nom local (`.local`, `.lan`, `.home.arpa`, `.internal`). **Derrière un proxy inverse ou avec votre propre nom de domaine, ajoutez-le à la nouvelle variable `WATTSLOT_ALLOWED_HOSTS`**, sinon WattSlot refuse la requête ; le journal indique le nom à ajouter.
  - Les modifications envoyées par une autre page web sont refusées.
  - La discussion avec les agents de conversation de Home Assistant depuis l'écran Assistant est désormais désactivée par défaut : Assist peut commander vos appareils, et le mode autonome n'a pas de connexion. Définissez `WATTSLOT_HOME_ASSISTANT_CHAT=true` pour la réactiver. Les modèles d'Open WebUI restent disponibles.
  - WattSlot tourne maintenant sous son propre utilisateur (`wattslot`, 1000) plutôt qu'en root. Au premier démarrage après la mise à jour, il lui donne son volume de données, une fois (quelques secondes). Avec un dossier de l'hôte au lieu d'un volume nommé, son propriétaire devient 1000 : définissez `WATTSLOT_UID` et `WATTSLOT_GID` pour garder votre propre utilisateur. Un fichier de jeton (`HA_TOKEN_FILE`) doit être lisible par cet utilisateur. `WATTSLOT_RUN_AS_ROOT=true` garde l'ancien fonctionnement.
  - La clé d'Open WebUI enregistrée n'est plus envoyée quand l'adresse change vers un autre serveur : il faut la ressaisir (vaut aussi pour l'application).

- **Un plan toujours calculé**
  - Un plancher de batterie qui monte dans la journée (50 % le soir, par exemple) n'empêche plus le calcul du plan.
  - Une durée minimale qui ne tient plus dans la journée (premier calcul tard le soir) donne un avertissement au lieu d'aucun plan.
  - Des prix de l'électricité négatifs, ou une revente plus chère que l'achat, ne cassent plus le plan.
  - Quand le calcul manque de temps sans trouver de solution, le plan précédent reste en place au lieu d'un plan sans valeur.

- **Des données fiables**
  - Plus d'heures à 0 kWh suivies d'un pic après un redémarrage ou une coupure de Home Assistant : WattSlot attend que l'historique soit comblé avant de faire les totaux.
  - Le dernier incrément d'un compteur, à la fin du cycle d'un appareil, est compté dans la minute, et non parfois des heures plus tard.
  - Les erreurs occasionnelles sur les installations chargées (« not enough values to unpack » dans le journal, un calcul horaire manqué) ont disparu : chaque partie de l'application a maintenant sa propre connexion à la base.
  - Les données sont écrites sur le disque à l'arrêt même quand Home Assistant ne répond pas, et une mise à jour de la base interrompue par une coupure de courant n'empêche plus le démarrage suivant.
  - Avec une longue conservation des relevés bruts (jusqu'à 30 jours), la lecture et le nettoyage des anciens jours ne se gênent plus.

- **Les heures à l'heure de la maison**
  - Les rappels « Me le rappeler » arrivent à l'heure de la maison, et non avec deux heures de retard en été.
  - L'interface affiche toutes les heures à l'heure de la maison, même ouverte depuis l'étranger.

- **Interface**
  - Un message d'erreur dans la barre de titre disparaît au succès suivant, et un rafraîchissement manqué d'Aujourd'hui garde la vue à l'écran avec un petit mot.
  - Fini les « 14h60 », et les nombres suivent la langue de l'interface.
  - Lancer une nouvelle conversation dans l'Assistant pendant qu'une réponse arrive ne fait plus revenir cette réponse.

- **Installation**
  - Sur une machine virtuelle dont le type de processeur cache certaines instructions (Proxmox avec le type `kvm64`), le journal explique désormais quoi changer au lieu d'afficher une erreur Python. Voir la nouvelle rubrique de dépannage.

- **Sous le capot**
  - Dépendances à jour (Python 3.12.15, Node 22.23.3, React, FastAPI…), et chaîne de publication renforcée.

## 0.9.6

### English

A new notification sends you the week's plan on the day you choose, and the plan now follows the real sky and the real battery during the day. The assistant went through nearly 2,900 test questions on 16 local model setups, to make its answers as reliable as possible and find the best model for a small installation: Qwen3 4B Instruct, which got every question of the test suite right on a small, low-power AI computer. The Settings have also been redone page by page, and the app now has Home Assistant's highest security rating.

- **Weekly plan notification** (new, requested by a user)
  - A sixth notification lists the appliances planned for the coming days, one line per day, for example "Saturday: washing machine 11 am – 1 pm".
  - You choose the day or days and the time it is sent (Sunday from 6 pm by default). Quiet hours and the choice of phone work as for the other notifications.
  - A day with nothing planned says so, and the test message shows the plan day by day, just as on your phone.

- **A plan closer to reality**
  - When the day turns out cloudier than forecast, the plan follows the solar production actually measured, instead of counting on sunshine that isn't coming. The dotted forecast curve follows too.
  - The battery is no longer shown charging or discharging when it can't: the current hour starts from its real level, and the tiny "0.0 kWh" blocks are gone.
  - Once an appliance has started, its explanation keeps the reasons its slot was chosen (solar surplus, off-peak hours, deadline…), instead of just "started at 9:59".
  - Charts › Week: the forecast production tooltip no longer shows a confusing "surplus", which was often negative.

- **Assistant**
  - Before filing a request ("run the dishwasher before tomorrow evening"), the assistant now always asks you to confirm.
  - Answers read better: full sentences, one figure for each thing (the day's cost, the battery level in %), no technical codes.
  - It finds the right information more easily: today's cost, the next appliance to start, why an appliance runs at a given time.
  - With an Open WebUI model, the Assistant page now really reads your plan, instead of answering that it hasn't been calculated yet.
  - For a small setup, the recommended local model is Qwen3 4B Instruct: fast, and right on every question of the test suite.

- **App status**
  - Sensors that are simply idle (a plug at 0 W, an appliance switched off) are no longer flagged as "silent". Only a reading frozen in a suspicious way is.
  - The page opens with a summary ("Nothing to report" or the number of problems by severity) and shows the three most important problems first. The others unfold with one click.

- **Settings and My home, redesigned**
  - Every Settings page now has the same clear layout: sections with titles, one line per setting with a short help, and a status card at the top. This covers the voice assistant, notifications, language and display, app status, automatic calculation and the Home Assistant connection.
  - Each notification's options fit on one line and unfold when you want to change them. The Save button is at the bottom of the page.
  - The Assistant page now holds only the conversation, over the full height of the screen. The step-by-step setup of Assist moved to Settings › Voice assistant.
  - My home › Data opens with a status card ("Your data is healthy" or the number of corrected values). Long lists of corrections are folded, and "Analyse a period" is right at hand.
  - Duplicate links are gone, and every page is comfortable on a phone, without scrolling sideways.

- **Security**
  - WattSlot now runs under its own protection profile (AppArmor): it can only touch its own files. Home Assistant gives it its highest security rating, 8 out of 8.
  - The documentation explains why WattSlot needs access to Home Assistant and what it does with it: it reads, sends your notifications, and never changes anything.
  - From this version on, every release is digitally signed, so anyone can check that it really comes from WattSlot.

### Français

Une nouvelle notification vous envoie le planning de la semaine le jour de votre choix, et le plan suit désormais le vrai ciel et la vraie batterie au fil de la journée. L'assistant a été soumis à près de 2 900 questions de test sur 16 configurations de modèles locaux, pour rendre ses réponses aussi fiables que possible et trouver le meilleur modèle pour une petite installation : Qwen3 4B Instruct, qui a répondu juste à toutes les questions de la suite de test sur un petit ordinateur d'IA basse consommation. Les Réglages ont aussi été refaits page par page, et l'application obtient la meilleure note de sécurité de Home Assistant.

- **Notification « Planning de la semaine »** (nouveau, demandé par un utilisateur)
  - Une sixième notification liste les appareils prévus pour les jours à venir, une ligne par jour, par exemple « Samedi : lave-linge 11 h – 13 h ».
  - Vous choisissez le ou les jours et l'heure d'envoi (le dimanche à partir de 18 h par défaut). Les heures de silence et le choix du téléphone fonctionnent comme pour les autres notifications.
  - Un jour sans rien de prévu le dit, et le message d'essai montre le planning jour par jour, comme sur votre téléphone.

- **Un plan plus proche de la réalité**
  - Quand la journée est plus nuageuse que prévu, le plan suit la production solaire réellement mesurée au lieu de compter sur un soleil qui ne vient pas. La courbe pointillée de prévision suit aussi.
  - La batterie n'est plus montrée en train de se charger ou de se décharger quand elle ne le peut pas : l'heure en cours part de son niveau réel, et les petits blocs « 0,0 kWh » ont disparu.
  - Une fois un appareil lancé, son explication garde les raisons du choix de son créneau (surplus solaire, heures creuses, échéance…), au lieu d'un simple « lancé à 9 h 59 ».
  - Courbes › Semaine : l'info-bulle de la production prévue n'affiche plus un « surplus » déroutant, souvent négatif.

- **Assistant**
  - Avant de déposer une demande (« lance le lave-vaisselle avant demain soir »), l'assistant vous demande désormais toujours de confirmer.
  - Les réponses se lisent mieux : des phrases complètes, un seul chiffre pour chaque chose (le coût de la journée, la batterie en %), plus aucun code technique.
  - Il trouve plus facilement la bonne information : le coût du jour, le prochain appareil à lancer, la raison de l'heure choisie pour un appareil.
  - Avec un modèle d'Open WebUI, la page Assistant lit vraiment votre plan au lieu de répondre qu'il n'est pas encore calculé.
  - Pour une petite installation, le modèle local conseillé est Qwen3 4B Instruct : rapide, et juste sur toutes les questions de la suite de test.

- **État de l'application**
  - Les capteurs simplement au repos (une prise à 0 W, un appareil éteint) ne sont plus signalés comme « muets ». Seul un relevé figé de façon suspecte l'est encore.
  - La page s'ouvre sur un résumé (« Rien à signaler » ou le nombre de problèmes par gravité) et montre d'abord les trois problèmes les plus importants. Les autres se déplient d'un clic.

- **Réglages et Ma maison, refaits**
  - Toutes les pages des Réglages ont maintenant la même présentation claire : des sections titrées, une ligne par réglage avec une courte aide, et une carte d'état en tête. Cela concerne l'assistant vocal, les notifications, la langue et l'affichage, l'état de l'application, le calcul automatique et la connexion à Home Assistant.
  - Les options de chaque notification tiennent sur une ligne et se déplient pour les régler. Le bouton Enregistrer est en bas de page.
  - La page Assistant ne contient plus que la discussion, sur toute la hauteur de l'écran. Le pas à pas pour brancher Assist passe dans Réglages › Assistant vocal.
  - Ma maison › Données s'ouvre sur une carte d'état (« Vos données sont saines » ou le nombre de valeurs corrigées). Les longues listes de corrections sont repliées, et « Analyser une période » est à portée de main.
  - Les liens en double ont disparu, et chaque page est confortable sur téléphone, sans défilement de côté.

- **Sécurité**
  - WattSlot tourne désormais sous son propre profil de protection (AppArmor) : il ne peut toucher qu'à ses propres fichiers. Home Assistant lui donne sa meilleure note de sécurité, 8 sur 8.
  - La documentation explique pourquoi WattSlot a besoin d'accéder à Home Assistant et ce qu'il en fait : il lit, envoie vos notifications et ne modifie jamais rien.
  - À partir de cette version, chaque version publiée est signée numériquement : chacun peut vérifier qu'elle vient bien de WattSlot.

## 0.9.5

### English

The day charts now read like clockwork, from midnight to midnight — and meters, planning and the Home Assistant connection shrug off restarts.

- **Day charts** (Today / Yesterday / Tomorrow)
  - The time axis runs from midnight to midnight on every graph, so the last hour of the day (11 pm – midnight) is finally visible instead of being cut off.
  - Each graph is drawn the way its data deserves: production and consumption as steps filling each whole hour, the grid as bars with a line through them, and the battery level as points placed at the exact moment they describe (the point at 11 pm is the level at midnight).
  - Tooltips show the real time of each point — "9:22 pm" for a reading taken at 9:22, not just the round hour — along with its time slot ("9 pm – 10 pm").
  - The ongoing hour now has two points: the forecast at the end of the hour and the live reading in the middle, so the battery or production curve no longer jumps to midnight or stops early.
  - All points are sorted and the whole day is covered from 0 h to 24 h: no more missing hour in the middle of a curve, and the measured curve ends exactly on the latest reading instead of one point before it.

- **Meters and data quality**
  - When Home Assistant restarts, a meter can briefly report a wrong (higher) index; this phantom reading is now cancelled like a dropout, so it no longer creates a huge spike or a several-hour gap in your real curves.
  - A counter jump that is physically impossible — more energy in one step than your installation could ever deliver — is ignored, no matter how long the wrong value lasts; when the real index comes back, it is counted as a normal difference.
  - Automatic corrections ("discard this reading") are re-checked against the raw measurement as long as it exists: if the value turns out plausible after all, the correction lifts by itself and the charts fill in again within about 15 minutes. Manual corrections are never touched.

- **Planning**
  - "Starts after" now also works for tasks scheduled on a specific day, not just today's: tomorrow's dryer set to run after the washer is now really placed after it, instead of sometimes before.
  - If you pick another start time for an appliance whose planned slot has already passed but never started, the appliance now really moves to the new time in the recalculated plan — previously the old slot stayed frozen and the new calculation changed nothing.

- **Home Assistant connection**
  - If WattSlot reconnects while Home Assistant is still starting up, it re-reads the states of all your entities a little later (about one minute, then five minutes after connecting), so "sensor not found" problems in the application status clear by themselves once Home Assistant is fully up.
  - "Check again" now really re-reads the states even when the connection already shows as active — before, it did nothing in that state and only restarting the app fixed the problem.

- **Project**
  - Daily download statistics of the app are now collected automatically every day (a small script queries the GitHub API and a scheduled workflow stores the result), so the team can see how many installations use each version.

### Français

Les courbes du jour se lisent désormais comme une horloge, de minuit à minuit — et compteurs, planning et connexion à Home Assistant encaissent les redémarrages sans accroc.

- **Courbes du jour** (Aujourd'hui / Hier / Demain)
  - L'axe du temps va désormais de minuit à minuit sur chaque graphe : la dernière heure de la journée (23 h – minuit) est enfin visible au lieu d'être coupée.
  - Chaque graphe est tracé selon la nature de ses données : production et consommation en paliers remplissant chaque heure entière, réseau en barres traversées par une ligne, niveau de batterie en points placés à l'instant exact qu'ils décrivent (le point de 23 h est le niveau à minuit).
  - Les info-bulles indiquent l'heure réelle de chaque point — « 21 h 22 » pour un relevé pris à 21 h 22, pas seulement l'heure ronde — avec sa tranche (« 21 h – 22 h »).
  - La tranche en cours comporte désormais deux points : la prévision à la fin de l'heure et le relevé en direct au milieu ; la courbe de batterie ou de production ne saute donc plus jusqu'à minuit et ne s'arrête plus en avance.
  - Tous les points sont triés et toute la journée est couverte de 0 h à 24 h : plus d'heure manquante au milieu d'une courbe, et la courbe mesurée s'arrête exactement sur le dernier relevé au lieu de s'arrêter un point avant.

- **Compteurs et qualité des données**
  - Au redémarrage de Home Assistant, un compteur peut rapporter brièvement un index erroné (plus haut) ; ce relevé fantôme est désormais annulé comme une coupure : plus de pic géant ni de trou de plusieurs heures dans vos courbes réelles.
  - Un saut de compteur physiquement impossible — plus d'énergie en un seul pas que votre installation ne pourrait jamais en délivrer — est ignoré, quelle que soit la durée de la mauvaise valeur ; quand l'index réel revient, il est compté comme un écart normal.
  - Les corrections automatiques (« écarter cette mesure ») sont revérifiées contre la mesure brute tant qu'elle existe : si la valeur s'avère finalement plausible, la correction se lève toute seule et les courbes se remplissent à nouveau en environ 15 minutes. Les corrections manuelles ne sont jamais touchées.

- **Planning**
  - « Démarre après » fonctionne aussi pour les tâches prévues à un jour précis, pas seulement pour aujourd'hui : le sèche-linge de demain réglé « après le lave-linge » est désormais réellement placé après, et non parfois avant.
  - Si vous choisissez une autre heure de départ pour un appareil dont le créneau prévu est déjà passé mais ne s'est pas lancé, l'appareil est réellement déplacé à la nouvelle heure dans le plan recalculé — auparavant l'ancien créneau restait figé et le nouveau calcul ne changeait rien.

- **Connexion à Home Assistant**
  - Si WattSlot se reconnecte pendant que Home Assistant démarre encore, il relit un peu plus tard les états de toutes vos entités (environ une minute, puis cinq minutes après la connexion) : les problèmes « capteur introuvable » affichés dans l'état de l'application disparaissent donc d'eux-mêmes une fois Home Assistant complètement démarré.
  - « Vérifier à nouveau » relit réellement les états même quand la connexion est déjà active — auparavant, il ne faisait rien dans cet état et seul un redémarrage de l'application réglait le problème.

- **Projet**
  - Des statistiques de téléchargement quotidiennes de l'application sont désormais collectées automatiquement chaque jour (un petit script interroge l'API GitHub et un workflow planifié enregistre le résultat), pour voir combien d'installations utilisent chaque version.

## 0.9.4

WattSlot speaks more precisely, and the graph of your home becomes an explorer.

- **Assistant**: it now answers questions about cost, the next appliance to start, your tariff and your requests. The time it took to answer is shown.
- **Tariff**: time-of-use price bands can start and end at the exact minute (off-peak from 10:30 pm, for instance); prices are weighed by the minute, a band's end always follows its start in the day, and the minute is shown right next to the hour.
- **Graph of your home**: a whole new graph to explore your home — a global view of everything at once, double-click to enter an element and **Back** to come out, full screen, and a search to find an element. Many readability fixes: no more overlapping objects, views centered on first display, a lower zoom floor, a clearer properties panel.
- **Day timeline**: the other possible starts of an appliance appear right on the day's timeline; a planned appliance can be cancelled from the timeline or from **Next action**; an appliance already running no longer opens a choice sheet.
- **My home**: a device's sensor can be replaced from its sheet; the sensor list fits in the sheet and the unit is shown next to it.
- **Data quality**: a corrected impossible reading now fills the gap in the charts, the corrected value replaces the wrong one, and the message about a discarded reading follows the range you are viewing.
- **Today**: the trend is now a pill you can read at a glance, shown at the top of the Battery and Sun cards.
- **Charts**: legend settings moved under a **Customize** icon in the title bar; **Compute** and **Refresh real data** became icons in the title bar, with the age of the last calculation staying stable.
- **Fixes**: the measured production is 0 kWh after sunset; the connection to Home Assistant is repaired after its restart; **Other starts** is readable in all themes.

## 0.9.3

WattSlot now adapts to your home: no talk of the sun without panels, nor of a battery without one.

- Without solar panels, the weather, production, surplus and self-consumption disappear from every screen; without a battery, everything about the battery too. Use **Read Home Assistant again** in **My home › Devices** if you add them later.
- No appliance to place yet (none in the Energy dashboard): Today and the first steps invite you to add one.
- Provisional plan: while WattSlot is still importing your Home Assistant history, the plan says so; its figures become accurate at the first calculation after the import.
- First steps: the status shows "Getting started" instead of a red "calculation blocked"; it refreshes when you change screen and after a calculation. Templates are named after your contract (single price, off-peak hours, Tempo, dynamic price).
- Detection: a power setting (an inverter's limit, for instance) is no longer taken for a measured power; the grid and an unnamed battery get a name in your Home Assistant language; a missing sensor is reported once.

## 0.9.2

Fixes found while installing the beta on a fresh Home Assistant.

- First steps: when something required is missing before the first plan (a solar forecast, for instance), the last step says what and opens the right setting, instead of "All set" and a calculation that silently did nothing. A calculation that fails is now reported.
- Standalone (Docker): the Home Assistant address given in `HA_URL` is filled in on the connection page.

## 0.9.1

Public beta for testers: clearer screens, data you can trust, and an easy way to give feedback.

- Beta: a "Beta" badge, a **Give feedback** button at the bottom of Settings (a ready-made form on GitHub), and a **Support WattSlot** card (GitHub Sponsors, Ko-fi).
- New **Charts** section: the figures and charts of the plan, moved out of Planning. The week is a table with one row per day.
- **My home** in four tabs (Essentials, Devices, Data, Advanced), one setting per sheet, and a complete sheet for each device.
- **Data quality**: WattSlot checks your meters, corrects impossible readings (a sensor dropout counted as a reset) and lets you choose another correction or undo it. One wrong reading no longer hides the others in the charts. The original data is never changed.
- **Other possible starts**: up to three other starts proposed by the plan, with their effect on the cost; choose one, or go back to the calculation's choice.
- Planning: **My requests** under the plan; Compute and Refresh next to the tabs; plan indicators for the whole day.
- **Assistant**: chat with Home Assistant's assistant (or Open WebUI) from the app, with the conversation kept; the internal address of the MCP server is remembered and can be changed.
- Your contract: subscription and subscribed power; the currency of your prices, shown everywhere.
- Week: where the horizon stops is explained, and missing days are shown.
- Fixes: a clear message when the expected consumption is impossible; the forecast production axis of the week starts at 0; no more tiny negative values or duplicated hours; no more occasional "Unable to read the plan".
- New README and user guide in English and French, with new screenshots.

## 0.9.0

Public beta, under the new name WattSlot.

- New name, icon and logo: WattSlot is a new app in Home Assistant (`wattslot`), installed from a public repository without any token.
- Homes without solar panels: off-peak, day colour or dynamic tariffs work on their own, without solar forecast.
- New version notice in Settings and Application status.
- Planning of appliances: taller tracks without legend, planned above and measured below, energy written in each block.
- History import writes about 5 times less to disk.
- Solver retries once differently when it wrongly reports a plan as impossible; the "battery full" bonus only breaks ties.
- Fixes: first-step "Notification" check, today's real data right after the update, start times of today's real cycles, hour axis of daily charts, stale warning of an appliance already placed in today's plan.
- The old v1 dashboard is removed.
- User documentation in English and French, links to support the project.

## 0.8.0

Home Assistant app quality: updates, backups and options.

- Updates from the app store: the app is published on its own branch, only once its image is online, so Home Assistant offers "Update" for each new version.
- Hot backups: before Home Assistant copies the app's folder, the app freezes a consistent copy of its database and graph; only that copy is backed up, and it is put back in place after a restore. Raw readings are left out (kept 3 days, rebuilt from Home Assistant's history).
- Options, in English and French: log level, how long raw readings (1 to 30 days) and quarter-hour data (31 to 3660 days) are kept.
- Clean stop: 30 seconds to write pending data before stopping; watched by the image's health check, so Home Assistant's watchdog restarts the app if it stops answering.
- Icon, logo and updated documentation.

## 0.7.0

First version planned for everyday use (development phases 0 to 6 bis).

- Reads your home from Home Assistant's Energy dashboard: solar production, grid, battery and appliances; history imported from Home Assistant's statistics.
- Daily plan and seven-day horizon: when to start each appliance, when to charge and discharge the battery, around solar forecast and electricity prices (single, off-peak, day colour or dynamic).
- Your home, your rules: appliance behaviours, time constraints, recurrences, battery settings, objective (cost, self-consumption, grid, CO₂), ready-made templates, backup and sharing.
- New interface: Today, Planning (agenda and detailed charts), My home in plain sentences, Assistant, Settings; guided first steps; five themes with automatic light and dark; six languages (German, Dutch, Spanish and Italian to be reviewed).
- Requests from the app or Home Assistant's Assist, reminders, configurable notifications.
- MCP server for Home Assistant's Assist (`/mcp`).
- Application status: problems explained in plain words, anonymised report.

## 0.0.1

- First development build: application state and connection to Home Assistant.
