# Álibi — Servidor (MVP)

Servidor em tempo real do jogo: cria salas, dá a cada jogador um canal privado
(o "Sussurro"), guarda o estado no servidor e usa uma IA como Diretor.
Roda sem chave de IA (com falas pré-escritas) e, com chave, usa a IA de verdade.

## O que tem aqui
- `server.js` — o servidor inteiro (inclui um cliente de teste na página inicial).
- `package.json` — define como iniciar e a única dependência (`ws`).
- `.env.example` — modelo das variáveis de ambiente (a chave da IA vai aqui no Render).
- `render.yaml` — configuração opcional de deploy.

## Como subir no Render (passo a passo, sem pressa)

### 1) Criar o repositório no GitHub
1. No GitHub (logado), clique no **+** no topo direito → **New repository**.
2. Nome: `alibi-server`. Deixe **Public**. Clique **Create repository**.
3. Na página do repositório vazio, clique em **uploading an existing file**
   (ou **Add file → Upload files**).
4. Arraste os 5 arquivos desta pasta (`server.js`, `package.json`, `.env.example`,
   `render.yaml`, `README.md`) para a área de upload.
5. Clique em **Commit changes**.

### 2) Criar o serviço no Render
1. No painel do Render, clique em **New** → **Web Service**.
2. Conecte sua conta do GitHub e escolha o repositório `alibi-server`.
3. Confirme os campos:
   - **Runtime:** Node
   - **Build Command:** `npm install`
   - **Start Command:** `npm start`
   - **Instance Type:** Free
4. Em **Environment Variables**, adicione (só se já tiver a chave da IA):
   - `AI_PROVIDER` = `gemini`
   - `AI_MODEL` = `gemini-1.5-flash-latest`
   - `AI_API_KEY` = (sua chave)
   Sem a chave, o jogo roda mesmo assim, com falas pré-escritas.
5. Clique em **Create Web Service** e espere o deploy terminar (alguns minutos).

### 3) Testar
1. O Render te dá uma URL (algo como `https://alibi-server.onrender.com`).
2. Abra essa URL no celular. Digite um nome e **Criar sala** — anote o código.
3. Abra a mesma URL em outro celular (ou outra aba), **Entre** com o código.
4. No aparelho do host, **Começar**. Cada aparelho recebe um papel e um sussurro
   **diferente**. Enviem ações, o host avança os atos, e no fim todos votam.

> Observação: no plano Free o serviço "dorme" quando ninguém usa e demora alguns
> segundos pra acordar no primeiro acesso. Normal. Resolve-se no plano pago (~US$ 7/mês).

## Trocar a IA depois
Mude `AI_PROVIDER` e `AI_MODEL` nas variáveis do Render. O código já aceita
`gemini` e `openai` sem reescrever nada.
