# AutoDM Instagram

Automação de mensagens no Instagram, no estilo ManyChat, rodando em um Cloudflare Worker com custo zero.

Quando alguém comenta uma palavra-chave num post (ex.: "quero"), o sistema:
1. responde o comentário em público ("Te mandei na DM!");
2. manda uma DM com cartão, imagem e botão de link;
3. registra métricas por dia no Cloudflare KV;
4. envia um lembrete único antes de fechar a janela de 24 h do Instagram.

## Destaques
- **Várias contas** num Worker só, cada uma com token, palavras e link próprios
- **Validação de assinatura** do webhook da Meta (HMAC SHA-256 com o App Secret)
- **Tolerância a erro de digitação** nas palavras-chave ("kero", "qero", "link")
- **Lista de bloqueio** e trava contra envio repetido
- Página de política de privacidade embutida (exigência da Meta)
- Captura de leads em formulário (Brevo)

## Stack
JavaScript · Cloudflare Workers · Cloudflare KV · Cron Triggers · Instagram Graph API (Meta)

## Como rodar
```bash
cp wrangler.example.jsonc wrangler.jsonc   # preencha o ID do KV
npx wrangler secret put APP_SECRET
npx wrangler secret put VERIFY_TOKEN
npx wrangler secret put IG_TOKEN
npx wrangler deploy
```
Depois, cadastre a URL do Worker como webhook do app na Meta (campos `comments` e `messages`).

## Como foi feito
Desenvolvido com IA (Claude) como par de programação: eu defini o problema e as regras de negócio e testei em produção; a IA ajudou a escrever e revisar o código. O sistema já rodou em produção atendendo contas reais.
