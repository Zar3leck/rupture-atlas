-- StaticConstructObject_Internal of the StarRupture dedicated server, build 27247824: its first 48 bytes, found once in the program.
-- UE4SS finds two candidates by itself. To be checked again at every update of the game.
function Register()
    return "48 89 5C 24 10 48 89 74 24 18 48 89 7C 24 20 55 41 54 41 55 41 56 41 57 48 8D AC 24 10 FE FF FF 48 81 EC F0 02 00 00 48 8B 05 A2 63 C9 0B 48 33"
end

function OnMatchFound(MatchAddress)
    return MatchAddress
end
