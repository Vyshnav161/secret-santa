# Secret Santa

Everyone enters their email, the gift they want, and the email of the person they got. Answers are relayed by email and stay anonymous.

Firebase Hosting (page) + Cloud Function `submit` + Firestore (`entries`). Emails are sent through Gmail SMTP.

## Deploy
    firebase login
    firebase functions:secrets:set SMTP_PASS   # Gmail app password
    firebase deploy
