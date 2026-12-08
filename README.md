# Secret Santa

Everyone enters their email, the gift they want, and the email of the person they got. Answers are relayed by email and stay anonymous.

## Run locally
    cp .env.example .env   # fill in SMTP details (Gmail needs an app password)
    npm install && npm start

## Deploy on Render
Create a new Blueprint from this repo, then set `SMTP_PASS` in the dashboard.
