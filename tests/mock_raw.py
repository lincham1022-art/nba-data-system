import json, random, sys
from pathlib import Path
root = Path(sys.argv[1]); random.seed(1)
teams = {1610612737:"ATL",1610612738:"BOS",1610612747:"LAL",1610612744:"GSW"}
tids = list(teams)
def season(s, y, prefix, with_detail):
    base = root/"raw"/s; (base/"summary").mkdir(parents=True,exist_ok=True); (base/"box").mkdir(exist_ok=True)
    players = {t:[t*0+ (tids.index(t)+1)*100+i for i in range(10)] for t in tids}
    if s=="2025-26": players[tids[0]][0], players[tids[1]][0] = players[tids[1]][0], players[tids[0]][0]  # traded between seasons
    P,T=[],[]
    gnum=0
    for d in range(1,21):
        h,a = random.sample(tids,2); gnum+=1
        gid=f"00{prefix}{y%100:02d}{gnum:05d}"; date=f"{y}-11-{d:02d}"
        tot={}
        box=[]
        for t,opp,home in ((h,a,True),(a,h,False)):
            pts_sum=0
            for i,pid in enumerate(players[t]):
                fga=random.randint(0,20); fgm=random.randint(0,fga); fg3a=random.randint(0,fga); fg3m=min(random.randint(0,fg3a),fgm)
                fta=random.randint(0,8); ftm=random.randint(0,fta); o=random.randint(0,4); dr=random.randint(0,8)
                pts=2*fgm+fg3m+ftm; pts_sum+=pts
                P.append(dict(SEASON_ID=f"2{y}",PLAYER_ID=pid,PLAYER_NAME=f"First{pid} Last{pid}",TEAM_ID=t,GAME_ID=gid,GAME_DATE=date+"T00:00:00",
                  MATCHUP=f"{teams[t]} {'vs.' if home else '@'} {teams[opp]}",MIN=random.randint(5,40),FGM=fgm,FGA=fga,FG3M=fg3m,FG3A=fg3a,FTM=ftm,FTA=fta,
                  OREB=o,DREB=dr,REB=o+dr,AST=1,STL=1,BLK=0,TOV=2,PF=3,PTS=pts,PLUS_MINUS=0))
                box.append(dict(personId=pid,teamId=t,position="G" if i<5 else "",minutes=f"{random.randint(5,40)}:30"))
            tot[t]=pts_sum
            T.append(dict(TEAM_ID=t,GAME_ID=gid,GAME_DATE=date,MATCHUP=f"{teams[t]} {'vs.' if home else '@'} {teams[opp]}",PTS=pts_sum))
        if with_detail:
            ls=[]
            for t in (h,a):
                q=[tot[t]//5]*4; ls.append(dict(teamId=t,period1Score=q[0],period2Score=q[1],period3Score=q[2],period4Score=q[3],score=tot[t]))
            (base/"summary"/f"{gid}.json").write_text(json.dumps({"LineScore":ls}))
            (base/"box"/f"{gid}.json").write_text(json.dumps({"PlayerStats":box}))
    (base/"gamelog_P_Regular.json").write_text(json.dumps({"LeagueGameLog":P}))
    (base/"gamelog_T_Regular.json").write_text(json.dumps({"LeagueGameLog":T}))
    pi=[dict(PERSON_ID=pid,PLAYER_FIRST_NAME=f"F{pid}",PLAYER_LAST_NAME=f"L{pid}",POSITION="G",HEIGHT="6-6",WEIGHT="215",COUNTRY="USA",DRAFT_YEAR="2019" if pid%2 else "Undrafted") for t in tids for pid in players[t][:-1]]
    (base/"playerindex.json").write_text(json.dumps({"PlayerIndex":pi}))
season("2024-25",2024,"2",True); season("2025-26",2025,"2",True)
