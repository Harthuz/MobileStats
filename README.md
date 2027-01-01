# MobileStats

Monitor pessoal de uso do Android. O celular registra quais apps ficam em primeiro plano, envia os eventos para um PostgreSQL no seu computador pela rede Tailscale e mostra os gráficos no próprio app e em um painel web.

Nenhum dado de uso faz parte deste repositório: eventos, nomes dos apps instalados, senhas, tokens e endereços ficam só na sua máquina.

## Telas

Os prints usam dados fictícios.

### App

<p>
  <img src="docs/app-geral.png" width="250" alt="Resumo no celular: tempo de tela de hoje, média por dia e gráfico diário">
  <img src="docs/app-horarios.png" width="250" alt="Horários no celular: uso por hora do dia, separado por categoria">
  <img src="docs/app-metas.png" width="250" alt="Metas no celular, em tema escuro: dias dentro do limite de redes sociais">
</p>

### Painel web

![Visão geral: tempo de tela por dia, apps mais usados e categorias](docs/painel-geral.png)

![Horários: média por hora, ranking de apps e mapa de calor da semana](docs/painel-horarios.png)

## Como funciona

```
Android (UsageStatsManager → SQLite) ──HTTPS/Tailscale──▶ API (FastAPI) ──▶ PostgreSQL
        ▲                                                   │                   │
        └──────────── gráficos no app ◀─────────────────────┘     painel web ◀──┘
```

| Pasta | Conteúdo |
|---|---|
| `db/` | PostgreSQL 17 em Docker e o esquema |
| `server/app.py` | API de ingestão e consulta, com token por celular (porta 8765, só no IP do Tailscale) |
| `server/analytics.py` | Reconstrução de sessões e cálculos, usados pelo app e pelo painel |
| `server/dashboard.py`, `server/dashboard/` | Painel web (porta 8766, só em `127.0.0.1`) e a interface, também usada pelo app |
| `android/` | App em Java puro, sem bibliotecas externas, Android 10 ou mais novo |

## Instalação no computador

Requisitos: Docker com Compose, Python 3.12 e Tailscale com HTTPS ativado.

```bash
# 1. Banco
cp db/.env.example db/.env        # preencha a senha e o IP do Tailscale
chmod 600 db/.env
(cd db && docker-compose up -d)

# 2. API
cd server
python3 -m venv .venv && .venv/bin/pip install -r requirements.txt
mkdir -p certs
tailscale cert --cert-file certs/server.crt --key-file certs/server.key SEU-PC.SUA-REDE.ts.net

# 3. Cadastre o celular: o token aparece uma única vez
./run.sh create-device phone-01 America/Sao_Paulo

# 4. Serviços
./run.sh                          # API para o celular
./run.sh dashboard                # painel em http://127.0.0.1:8766
```

Para trocar o token: `./run.sh rotate-token phone-01`. Os serviços Python não sobem sozinhos quando o computador reinicia. O certificado vale cerca de 90 dias: repita o `tailscale cert` e reinicie a API.

## Instalação no celular

1. Instale o APK da página de releases.
2. Em **Ajustes**, libere o acesso aos dados de uso.
3. Preencha o servidor (`https://SEU-PC.SUA-REDE.ts.net:8765`), o ID e o token, e salve.
4. No Tailscale do celular, mantenha o DNS ligado, para o nome do computador funcionar.

A coleta roda a cada 15 minutos, mesmo sem conexão; o Android pode atrasar. Se atrasar muito, retire o app da economia de bateria. Sem acesso ao servidor, o app mostra a última cópia salva de cada consulta.

## Como os números são calculados

- **Sessão de app:** vai da entrada à saída do primeiro plano. Trocar de tela dentro do mesmo app não conta como nova abertura.
- **Tempo de tela:** tela ligada, inclusive bloqueada. Por isso pode ser maior que a soma dos apps.
- **Dias com cobertura:** a faixa analisada já terminou e teve ao menos 90% de coleta. Os outros dias aparecem como lacuna e ficam fora das médias.
- **Dia sem uso, mas com cobertura:** conta como zero.
- **Faixas que passam da meia-noite:** pertencem ao dia em que começam.

Os valores podem diferir do Bem-estar digital, que usa critérios próprios.

## Segurança

- A API exige token e cada celular só consulta os próprios dados. O banco guarda apenas o hash do token.
- No celular, o token é cifrado com o Android Keystore e não chega ao JavaScript.
- O painel web não tem login; não o publique fora de `127.0.0.1`.

## Compilar o app

```bash
cd android
echo "sdk.dir=$HOME/Android/Sdk" > local.properties
./gradlew assembleRelease         # app/build/outputs/apk/release/app-release.apk
```

O APK é assinado com a chave de debug da máquina. Um APK compilado em outro computador não atualiza o já instalado: é preciso desinstalar antes, e os eventos ainda não enviados se perdem.
