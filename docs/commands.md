# Commands

Commands are typed in the chat of the game, as `/wave` or `/give me titanium bar 50`. Nobody else sees the command or its answer. They need the [server module](server-module.md), which is on by default; players install nothing.

The same commands work from the **server page** of the interface, in the line of the chat or by choosing one in the list, with a small form for the player, the item or the amount.

## List

*Who* is the right a new server starts with. You can change it for each command.

| Command | What it does | Who |
|---|---|---|
| `/help [command]` | Lists the commands you may use, or explains one of them | Everybody |
| `/wave` | Time left before the warning of the next wave | Everybody |
| `/where` | Your position on the map | Everybody |
| `/sethome` | Makes the place where you stand your home, one per world | Chosen players |
| `/home` | Takes you back to your home | Chosen players |
| `/back` | Takes you back to where you were before the last teleportation by command | Chosen players |
| `/tp player` | Takes you next to a player | Chosen players |
| `/bring player` | Brings a player next to you | Administrators |
| `/give [me\|player\|all] item [amount]` | Gives an item. Open stacks are filled first; what does not fit is said | Administrators |
| `/take [me\|player\|all] item [amount]` | Takes an item away | Administrators |
| `/heal [me\|player\|all] [health]` | Health and shield at the maximum. With `health`, health alone | Administrators |
| `/shield [me\|player\|all]` | Shield at the maximum | Administrators |
| `/feed [me\|player\|all] [calories\|hydration]` | Calories and hydration at the maximum, or only the one you name | Administrators |
| `/cure [me\|player\|all]` | Removes the toxicity | Administrators |
| `/protect [me\|player\|off]` | Kills the enemies within 30 m of a player, until `/protect off` or until the player leaves | Administrators |
| `/wave fire\|cold` | Starts a fire wave, or a cold wave (experimental, unfinished in the game) | Administrators |
| `/wave pause\|resume` | Pauses the wave in progress, or resumes it | Administrators |
| `/wave next\|calm` | Moves the wave to its next stage, or brings back the calm | Administrators |
| `/enemies on\|off` | Turns the enemies of the whole map on or off | Administrators |
| `/kill` | Kills, once, all the enemies present on the map | Administrators |
| `/say text` | Message to all the players, signed by the server | Administrators |
| `/save` | Saves the world | Administrators |
| `/restart minutes\|cancel` | Restarts the server in 1 to 60 minutes, announced in the chat, or cancels it | Administrators |

`[…]` is optional, `|` separates the choices.

## How to write them

- **A player**: the first letters of their name are enough when only one player matches. `me` is you, and it is the default. `all` is everybody online. With `/give` and `/take`, write the whole name; for a name with a space, use the list of the server page.
- **An item**: its name in any of the 12 languages of the game, whole or in part, without accents or capitals. `/give me titanium bar 50` and `/give me lingot de titane 50` are the same. When several items match, the answer lists them.
- **An amount**: 1 when you leave it out, 10,000 at most.

```text
/give titanium bar 20            20 titanium bars for you
/give Nova titanium bar 20       the same for Nova
/give all titanium bar 20        for everybody online
/feed Nova calories              only the calories of Nova
/restart 10                      restart in ten minutes, announced
/restart cancel                  no restart after all
```

Items given are materials, food and ammunition. Weapons and L.E.M. modules go through a [change of the save](saves-and-worlds.md#changing-the-inventory-of-a-player).

## Who may use each command

*Administration*, *In game*. Each command is open to:

- **everybody**;
- **chosen players**: the administrators, and the players you pick;
- **administrators**;
- **nobody**: the command is off.

`/wave` and `/wave fire…` are two separate rights: reading the time of the next wave can be open to all while starting one is not.

## "Confirm that it is you"

The game server does not check the account number that the game of a player declares. So the first time you type a reserved command, the server page asks you, signed in with Steam, to confirm that it is really you in the game. **Answer yes only if you are typing it at that moment.**

It is asked once for each account, and again when the game identifies you differently. Commands sent from the web page ask nothing: Steam has already said who you are.

## Good to know

- `/kill` acts once. During an attack, new enemies come out within seconds: use `/enemies off` or `/protect` for a lasting effect.
- `/wave next` and `/wave calm` shorten the stages step by step. They still do their real damage. See [Actions of the administrators](interface.md#actions-of-the-administrators).
- A teleportation is refused in the sea, in dangerous areas and on top of giant structures.
- Each command that changes something writes its name, never its content, in the container log.
